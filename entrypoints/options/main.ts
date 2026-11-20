import { browser } from 'wxt/browser';
import { DEFAULT_SETTINGS, DEFAULT_VLM_PROMPT, ENDPOINT_PRESETS, getSettings, mergeDeep, saveSettings } from '@/lib/settings';
import { newEntry } from '@/lib/dictionary';
import { clearModelCache } from '@/lib/model-cache';
import { chat, listModels } from '@/lib/openai';
import type { DictEntry, Endpoint, Settings } from '@/lib/types';

let s: Settings;
const $ = <T extends HTMLElement>(sel: string, el: ParentNode = document) => el.querySelector(sel) as T;
const $$ = <T extends HTMLElement>(sel: string, el: ParentNode = document) => [...el.querySelectorAll(sel)] as T[];

// ---------------------------------------------------------------- path helpers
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

function bindAll() {
  for (const el of $$<HTMLInputElement>('[data-path]')) {
    const path = el.dataset.path!;
    writeInput(el, getPath(s, path));
    el.oninput = el.onchange = () => {
      setPath(s, path, readInput(el));
      save();
    };
  }
}

// ---------------------------------------------------------------- endpoints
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

// ---------------------------------------------------------------- dictionary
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
  // from,to[,scope[,site]] per line (tab or comma separated)
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.split(l.includes('\t') ? '\t' : ','))
    .filter((c) => c.length >= 2)
    .map(([from, to, scope, site]) =>
      newEntry({ from: from.trim(), to: to.trim(), scope: (['ocr', 'term', 'output'].includes(scope?.trim()) ? scope.trim() : 'term') as any, site: site?.trim() ?? '' }),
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

// ---------------------------------------------------------------- tests
async function testLibre(btn: HTMLButtonElement) {
  const old = btn.textContent;
  btn.textContent = 'Testing…';
  try {
    const base = s.local.libreUrl.replace(/\/+$/, '');
    const r = await fetch(`${base}/languages`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const langs = (await r.json()).map((l: any) => l.code);
    btn.textContent = `✓ ${langs.join(', ')}`;
  } catch (e: any) {
    btn.textContent = `✗ ${e?.message ?? e}`;
  }
  setTimeout(() => (btn.textContent = old), 5000);
}

// ---------------------------------------------------------------- init
async function main() {
  s = await getSettings();
  buildEndpoints();
  bindAll();
  renderDict();

  $('#resetPrompt').onclick = () => {
    s.vlm.systemPrompt = DEFAULT_VLM_PROMPT;
    bindAll();
    save();
  };
  $<HTMLButtonElement>('[data-test=libre]').onclick = (e) => testLibre(e.currentTarget as HTMLButtonElement);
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
  $<HTMLButtonElement>('#clearModels').onclick = async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    const old = btn.textContent;
    await clearModelCache();
    btn.textContent = '✓ Cleared';
    setTimeout(() => (btn.textContent = old), 2000);
  };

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
      entries = (Array.isArray(data) ? data : Object.entries(data).map(([from, to]) => ({ from, to }))).map((x: any) => newEntry({ ...x, id: undefined }));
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
