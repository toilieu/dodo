/**
 * Local WebGPU GGUF translation engine powered by @wllama/wllama (v4+).
 * Runs in Chrome's offscreen document or Firefox's background event page.
 * Models are downloaded on-demand from Hugging Face and cached in OPFS.
 */
import { ModelManager, Wllama } from '@wllama/wllama';
import { browser } from 'wxt/browser';
import { LANG_NAMES, WLLAMA_PRESETS } from './settings';
import type { WllamaPreset, WllamaTranslateRequest } from './types';

let instance: Wllama | null = null;
let loadedUrl = '';
let loadedGpuLayers = -1;
let chain: Promise<unknown> = Promise.resolve();
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let lastProgressAt = 0;

function reportProgress(model: string, loaded: number, total: number, done = false) {
  const now = Date.now();
  if (!done && now - lastProgressAt < 200) return;
  lastProgressAt = now;
  browser.runtime
    .sendMessage({ type: 'model-download-progress', progress: { model, loaded, total, done } })
    .catch(() => {});
}

function resolveModel(preset: WllamaPreset, customUrl: string): { url: string; label: string; promptMode: 'chat' | 'hymt' } {
  if (preset === 'custom') {
    const u = customUrl.trim();
    if (!u) throw new Error('Custom GGUF URL is empty. Set a .gguf URL in Settings → Local mode → WebGPU.');
    return { url: u, label: u.split('/').pop() || 'Custom GGUF', promptMode: 'chat' };
  }
  if (preset === 'bergamot') {
    throw new Error('Wllama called while preset is bergamot');
  }
  const p = WLLAMA_PRESETS[preset];
  return { url: p.url, label: p.label, promptMode: p.promptMode };
}

async function ensureModel(url: string, label: string, nGpuLayers: number): Promise<Wllama> {
  if (instance && loadedUrl === url && loadedGpuLayers === nGpuLayers) {
    return instance;
  }
  await unloadWllama();

  const wasmUrl = browser.runtime.getURL('/wllama/wllama.wasm' as any);
  const wllama = new Wllama({ default: wasmUrl });
  await wllama.loadModelFromUrl(url, {
    n_ctx: 2048,
    n_gpu_layers: nGpuLayers,
    progressCallback: ({ loaded, total }) => {
      if (total > 0) reportProgress(label, loaded, total, loaded >= total);
    },
  });
  reportProgress(label, 1, 1, true);
  instance = wllama;
  loadedUrl = url;
  loadedGpuLayers = nGpuLayers;
  console.debug(`[MT] wllama loaded ${label} (n_gpu_layers=${nGpuLayers})`);
  return wllama;
}

export async function unloadWllama(): Promise<void> {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  if (instance) {
    try {
      await instance.exit();
    } catch {}
    instance = null;
    loadedUrl = '';
    loadedGpuLayers = -1;
    console.debug('[MT] Unloaded wllama model');
  }
}

export async function clearWllamaCache(): Promise<void> {
  await unloadWllama();
  try {
    const wasmUrl = browser.runtime.getURL('/wllama/wllama.wasm' as any);
    const tmp = new Wllama({ default: wasmUrl });
    await tmp.cacheManager.clear();
  } catch (e) {
    console.warn('[MT] wllama cacheManager.clear failed:', e);
  }
}

function scheduleIdleUnload(minutes: number) {
  if (idleTimer) clearTimeout(idleTimer);
  if (!minutes || minutes <= 0) return;
  idleTimer = setTimeout(() => {
    chain = chain.then(() => unloadWllama()).catch(() => {});
  }, minutes * 60_000);
}

function parseNumberedLines(raw: string, expected: number): string[] {
  const cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const lines = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Try matching explicit "1. ...", "2) ...", "[1] ..." numbering first
  const byIdx = new Map<number, string>();
  for (const line of lines) {
    const m = line.match(/^(?:\[)?(\d+)(?:\])?[.):\-]\s*(.+)$/);
    if (m) {
      const idx = Number(m[1]) - 1;
      if (idx >= 0 && idx < expected && !byIdx.has(idx)) {
        byIdx.set(idx, m[2].trim());
      }
    }
  }
  if (byIdx.size === expected) {
    return Array.from({ length: expected }, (_, i) => byIdx.get(i) ?? '');
  }

  // Fallback: strip leading numbering and map line-by-line
  const stripped = lines.map((l) => l.replace(/^(?:\[)?\d+(?:\])?[.):\-]\s*/, '').trim());
  if (stripped.length >= expected) {
    return stripped.slice(0, expected);
  }
  return Array.from({ length: expected }, (_, i) => byIdx.get(i) ?? stripped[i] ?? '');
}

const VI_RULE =
  ' When speaker hierarchy is unclear, omit redundant subject pronouns where natural, or use neutral pronouns (tôi/cậu or mình/cậu).';

async function translateBatch(req: WllamaTranslateRequest): Promise<string[]> {
  if (!req.texts.length) return [];
  const { url, label, promptMode } = resolveModel(req.preset, req.customGgufUrl);
  const wllama = await ensureModel(url, label, req.nGpuLayers ?? 99);

  const srcName = LANG_NAMES[req.from] ?? req.from;
  const tgtName = LANG_NAMES[req.to] ?? req.to;
  const numbered = req.texts.map((t, i) => `${i + 1}. ${t}`).join('\n');
  const maxTokens = Math.min(1024, Math.max(256, req.texts.length * 48));

  let messages: Array<{ role: 'system' | 'user'; content: string }>;
  let chatKwargs: Record<string, any> | undefined;

  if (promptMode === 'hymt') {
    const ctxPrefix = req.contextText ? `${req.contextText}\n\n` : '';
    messages = [
      {
        role: 'user',
        content: `${ctxPrefix}Translate the following segment into ${tgtName}, without additional explanation.\n\n${numbered}`,
      },
    ];
  } else {
    const viRule = req.to === 'vi' ? VI_RULE : '';
    const sys =
      `You are a manga translator translating into natural ${tgtName}. ` +
      `Translate each numbered line concisely so it fits in a speech bubble. ` +
      `Keep character tone and manga nuance.${viRule} ` +
      `Output ONLY the translated lines with the exact same numbering (1., 2., ...), nothing else.`;
    const user = `${req.contextText ? req.contextText + '\n\n' : ''}Translate these ${srcName} manga lines into ${tgtName}:\n${numbered}`;
    messages = [
      { role: 'system', content: sys },
      { role: 'user', content: user },
    ];
    chatKwargs = { enable_thinking: false };
  }

  const resp = await wllama.createChatCompletion({
    messages,
    max_tokens: maxTokens,
    temperature: 0,
    ...(chatKwargs ? { chat_template_kwargs: chatKwargs } : {}),
  } as any);

  scheduleIdleUnload(req.idleUnloadMinutes ?? 5);
  const content = String((resp as any)?.choices?.[0]?.message?.content ?? '').trim();
  return parseNumberedLines(content, req.texts.length);
}

export async function preloadWllamaModel(
  preset: WllamaPreset,
  customGgufUrl: string,
  _nGpuLayers?: number,
  onProgress?: (model: string, loaded: number, total: number, done: boolean) => void,
): Promise<void> {
  if (preset === 'bergamot') return;
  const { url, label } = resolveModel(preset, customGgufUrl);
  const emit = onProgress ?? reportProgress;
  const mm = new ModelManager();
  await mm.getModelOrDownload(
    { url },
    {
      progressCallback: ({ loaded, total }) => {
        if (total > 0) emit(label, loaded, total, loaded >= total);
      },
    },
  );
  emit(label, 1, 1, true);
}

export function runWllamaTranslate(req: WllamaTranslateRequest): Promise<string[]> {
  const p = chain.then(() => translateBatch(req));
  chain = p.catch(() => {});
  return p;
}
