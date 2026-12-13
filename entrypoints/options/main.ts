import { browser } from 'wxt/browser';
import { DEFAULT_SETTINGS, ENDPOINT_PRESETS, getSettings, mergeDeep, saveSettings } from '@/lib/settings';
import { newEntry } from '@/lib/dictionary';
import { getStorageUsageBytes } from '@/lib/model-cache';
import { preloadMangaOcrModels } from '@/lib/manga-ocr-engine';
import { chat, listModels } from '@/lib/openai';
import { preloadWllamaModel } from '@/lib/wllama-engine';
import type { GpuInfoResp, ModelDownloadProgress, Resp } from '@/lib/messages';
import type { DictEntry, Endpoint, Settings } from '@/lib/types';

let s: Settings;
const $ = <T extends HTMLElement>(sel: string, el: ParentNode = document) => el.querySelector(sel) as T;
const $$ = <T extends HTMLElement>(sel: string, el: ParentNode = document) => [...el.querySelectorAll(sel)] as T[];

function getPath(obj: any, path: string) {
  return path.split('.').reduce((o, k) => o?.[k], obj);
}
function setPath(obj: any, path: string, v: any) {
  const ks = path.split('.');
  const last = ks.pop()!;
  ks.reduce((o, k) => o[k], obj)[last] = v;
}

let saveTimer: any;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    await saveSettings(s);
    const el = $('#saved');
    el.classList.add('show');
    setTimeout(() => el.classList.remove('show'), 1200);
  }, 250);
}

function readInput(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): any {
  if (el instanceof HTMLInputElement && el.type === 'checkbox') return el.checked;
  if (el instanceof HTMLInputElement && el.type === 'number') return el.value === '' ? 0 : Number(el.value);
  return el.value;
}
function writeInput(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, v: any) {
  if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = !!v;
  else el.value = v ?? '';
}

function syncVisibility() {
  $('#customGgufRow').hidden = s.local.webgpu.llmPreset !== 'custom';
  $('#llmSection').hidden = s.local.translator !== 'llm';
  // Mirror the selected <option>'s tooltip onto its parent <select> so hovering shows meta info
  for (const sel of $$<HTMLSelectElement>('select[data-path]')) {
    const opt = sel.selectedOptions[0];
    sel.title = opt?.title ?? '';
  }
}

function bindAll() {
  for (const el of $$<HTMLInputElement>('[data-path]')) {
    const path = el.dataset.path!;
    writeInput(el, getPath(s, path));
    el.oninput = el.onchange = () => {
      setPath(s, path, readInput(el));
      syncVisibility();
      save();
    };
  }
  syncVisibility();
}

function buildEndpoints() {
  for (const box of $$<HTMLElement>('.endpoint')) {
    const path = box.dataset.ep!;
    box.replaceChildren(($('#endpointTpl') as HTMLTemplateElement).content.cloneNode(true));
    const preset = $<HTMLSelectElement>('[data-role=preset]', box);
    for (const [name, p] of Object.entries(ENDPOINT_PRESETS)) {
      const o = document.createElement('option');
      o.value = name;
      o.textContent = `${name} — ${p.baseUrl}`;
      o.title = p.note;
      preset.appendChild(o);
    }
    const ep = (): Endpoint => getPath(s, path);
    const result = $<HTMLElement>('[data-role=result]', box);
    for (const el of $$<HTMLInputElement>('[data-sub]', box)) {
      el.dataset.path = `${path}.${el.dataset.sub}`;
    }
    preset.onchange = () => {
      const p = ENDPOINT_PRESETS[preset.value];
      if (!p) return;
      ep().baseUrl = p.baseUrl;
      if (p.model) ep().model = p.model;
      result.textContent = p.note;
      result.className = 'result';
      bindAll();
      save();
    };
    $<HTMLButtonElement>('[data-role=test]', box).onclick = async () => {
      result.className = 'result';
      result.textContent = 'Testing…';
      try {
        let models: string[] = [];
        try {
          models = await listModels(ep());
        } catch {}
        const reply = await chat({ ...ep(), maxTokens: 16 }, [{ role: 'user', content: 'Reply with the single word: OK' }]);
        result.className = 'result ok';
        result.textContent = `✓ ${reply.trim().slice(0, 40)}${models.length ? ` · models: ${models.slice(0, 8).join(', ')}` : ''}`;
        if (models.length && !ep().model) {
          ep().model = models[0];
          bindAll();
          save();
        }
      } catch (e: any) {
        result.className = 'result err';
        result.textContent = '✗ ' + (e?.message ?? e);
      }
    };
  }
}

function renderDict() {
  const body = $('#dictBody');
  const f = ($('#dictFilter') as HTMLInputElement).value.toLowerCase();
  body.replaceChildren();
  for (const e of s.dictionary) {
    if (f && !`${e.from} ${e.to} ${e.site}`.toLowerCase().includes(f)) continue;
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="c"><input type="checkbox" data-k="enabled"></td>
      <td><select data-k="scope"><option value="term">term</option><option value="ocr">ocr</option><option value="output">output</option></select></td>
      <td><input type="text" data-k="from" placeholder="source"></td>
      <td><input type="text" data-k="to" placeholder="replacement"></td>
      <td class="c"><input type="checkbox" data-k="regex"></td>
      <td class="c"><input type="checkbox" data-k="caseSensitive"></td>
      <td><input type="text" data-k="site" placeholder="example.com"></td>
      <td class="x"><button title="Delete">✕</button></td>`;
    for (const el of $$<HTMLInputElement>('[data-k]', tr)) {
      const k = el.dataset.k as keyof DictEntry;
      writeInput(el, e[k]);
      el.oninput = el.onchange = () => {
        (e as any)[k] = readInput(el);
        save();
      };
    }
    $<HTMLButtonElement>('button', tr).onclick = () => {
      s.dictionary = s.dictionary.filter((x) => x.id !== e.id);
      save();
      renderDict();
    };
    body.appendChild(tr);
  }
}

function parseCsv(text: string): DictEntry[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.split(l.includes('\t') ? '\t' : ','))
    .filter((c) => c.length >= 2)
    .map(([from, to, scope, site]) =>
      newEntry({
        from: from.trim(),
        to: to.trim(),
        scope: (['ocr', 'term', 'output'].includes(scope?.trim()) ? scope.trim() : 'term') as any,
        site: site?.trim() ?? '',
      }),
    );
}

function download(name: string, data: unknown) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function pickFile(): Promise<{ name: string; text: string }> {
  const input = $<HTMLInputElement>('#file');
  input.value = '';
  return new Promise((resolve) => {
    input.onchange = async () => {
      const f = input.files?.[0];
      if (f) resolve({ name: f.name, text: await f.text() });
    };
    input.click();
  });
}

async function main() {
  s = await getSettings();
  buildEndpoints();
  bindAll();
  renderDict();

  if (import.meta.env.BROWSER === 'firefox') {
    const mlBtn = $<HTMLButtonElement>('#grantMl');
    const mlPerm = { permissions: ['trialML'] as any };
    const updateMlBtn = async () => {
      const has = await browser.permissions.contains(mlPerm).catch(() => false);
      mlBtn.hidden = false;
      mlBtn.textContent = has ? '✓ Firefox AI permission granted' : 'Grant Firefox AI permission';
    };
    updateMlBtn();
    mlBtn.onclick = async () => {
      try {
        await browser.permissions.request(mlPerm);
        await updateMlBtn();
      } catch (e: any) {
        mlBtn.textContent = '✗ ' + (e?.message ?? e);
      }
    };
  }

  async function refreshGpuStatus() {
    const el = $('#gpuStatus');
    try {
      const r = (await browser.runtime.sendMessage({ type: 'gpu-info' })) as GpuInfoResp;
      if (r?.ok && r.data.available) {
        const g = r.data;
        const parts = [
          'WebGPU ✓',
          [g.vendor, g.architecture].filter(Boolean).join(' / '),
          g.shaderF16 ? 'shader-f16 ✓' : 'no shader-f16',
          g.maxBufferSize ? `maxBuf ${(g.maxBufferSize / 1e9).toFixed(1)} GB` : '',
        ].filter(Boolean);
        el.className = 'result ok';
        el.textContent = parts.join(' · ');
      } else {
        el.className = 'result err';
        el.textContent = 'WebGPU unavailable (will fall back to CPU)';
      }
    } catch {
      el.className = 'result err';
      el.textContent = 'WebGPU check failed';
    }
  }

  async function refreshStorageUsage() {
    const el = $('#storageUsage');
    const bytes = await getStorageUsageBytes();
    if (!bytes) {
      el.textContent = '';
      return;
    }
    const mb = bytes / 1e6;
    el.textContent = mb >= 1000 ? `Cache: ${(mb / 1000).toFixed(2)} GB` : `Cache: ${mb.toFixed(0)} MB`;
  }

  refreshGpuStatus();
  refreshStorageUsage();

  function showProgress(model: string, loaded: number, total: number, done = false) {
    const el = $('#dlProgress');
    el.hidden = false;
    if (done) {
      el.textContent = `✓ Cached ${model}`;
      refreshStorageUsage();
      return;
    }
    const pct = total ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
    const mb = (loaded / 1e6).toFixed(0);
    const totMb = total ? ` / ${(total / 1e6).toFixed(0)} MB` : ' MB';
    el.textContent = `Downloading ${model}: ${pct}% (${mb}${totMb})`;
  }

  $<HTMLButtonElement>('#downloadGpu').onclick = async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    const prog = $('#dlProgress');
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Downloading…';
    prog.hidden = false;
    prog.textContent = 'Starting download (Bubble Detector + Manga-OCR + GGUF)…';
    try {
      await saveSettings(s);
      const { detectorModel, llmPreset, customGgufUrl, nGpuLayers } = s.local.webgpu;
      await preloadMangaOcrModels(detectorModel, showProgress);
      await preloadWllamaModel(llmPreset, customGgufUrl, nGpuLayers, showProgress);
      btn.textContent = '✓ Ready';
      prog.textContent = '✓ All selected WebGPU models are downloaded and cached.';
    } catch (err: any) {
      const errMsg = String(err?.message ?? err);
      btn.textContent = '✗ Failed';
      prog.textContent = '✗ Download error: ' + errMsg;
      console.error('[MT] Download models failed:', err);
    } finally {
      btn.disabled = false;
      await refreshStorageUsage();
      setTimeout(() => (btn.textContent = old), 3500);
    }
  };

  $<HTMLButtonElement>('#unloadGpu').onclick = async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    const old = btn.textContent;
    btn.textContent = 'Unloading…';
    await browser.runtime.sendMessage({ type: 'unload-gpu-models' }).catch(() => {});
    btn.textContent = '✓ Unloaded';
    setTimeout(() => (btn.textContent = old), 2000);
  };

  $<HTMLButtonElement>('#clearGpuCache').onclick = async (e) => {
    if (!confirm('Delete all downloaded OCR & GGUF models from browser cache?')) return;
    const btn = e.currentTarget as HTMLButtonElement;
    const old = btn.textContent;
    btn.textContent = 'Clearing…';
    const r = (await browser.runtime.sendMessage({ type: 'clear-gpu-cache' })) as Resp<null>;
    btn.textContent = r?.ok ? '✓ Cleared' : '✗ ' + (r && !r.ok ? r.error : 'Failed');
    await refreshStorageUsage();
    setTimeout(() => (btn.textContent = old), 2500);
  };

  browser.runtime.onMessage.addListener((msg: any) => {
    if (msg?.type !== 'model-download-progress' || !msg.progress) return;
    const p = msg.progress as ModelDownloadProgress;
    showProgress(p.model, p.loaded, p.total, p.done);
  });

  $('#dictAdd').onclick = () => {
    s.dictionary.unshift(newEntry());
    save();
    renderDict();
    ($('#dictBody input[data-k=from]') as HTMLInputElement)?.focus();
  };
  $('#dictFilter').oninput = renderDict;
  $('#dictExport').onclick = () => download('manga-translator-dictionary.json', s.dictionary);
  $('#dictImport').onclick = async () => {
    const { name, text } = await pickFile();
    let entries: DictEntry[];
    if (name.endsWith('.json')) {
      const data = JSON.parse(text);
      entries = (Array.isArray(data) ? data : Object.entries(data).map(([from, to]) => ({ from, to }))).map((x: any) =>
        newEntry({ ...x, id: undefined }),
      );
    } else entries = parseCsv(text);
    s.dictionary.push(...entries);
    save();
    renderDict();
    alert(`Imported ${entries.length} entries`);
  };

  $('#exportAll').onclick = () => download('manga-translator-settings.json', s);
  $('#importAll').onclick = async () => {
    const { text } = await pickFile();
    s = mergeDeep(DEFAULT_SETTINGS, JSON.parse(text));
    await saveSettings(s);
    location.reload();
  };
  $('#resetAll').onclick = async () => {
    if (!confirm('Reset all settings (including dictionary)?')) return;
    await saveSettings(structuredClone(DEFAULT_SETTINGS));
    location.reload();
  };
}

main();
