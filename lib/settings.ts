import { browser } from 'wxt/browser';
import type { Endpoint, Settings, WllamaPreset } from './types';

export const WLLAMA_PRESETS: Record<
  Exclude<WllamaPreset, 'bergamot' | 'custom'>,
  { label: string; url: string; sizeGb: string; promptMode: 'chat' | 'hymt'; note: string }
> = {
  'hy-mt3-1.8b': {
    label: 'Hy-MT3 1.8B',
    url: 'https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/resolve/main/Hy-MT3-1.8B-Q4_K_M.gguf',
    sizeGb: '1.35 GB',
    promptMode: 'hymt',
    note: 'Tencent Hy-MT3-1.8B Q4_K_M (1.35 GB) · ~28–32 tok/s on Radeon 780M · fast dedicated translation model.',
  },
  'gemma4-e4b': {
    label: 'Gemma 4 E4B',
    url: 'https://huggingface.co/unsloth/gemma-4-E4B-it-qat-GGUF/resolve/main/gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf',
    sizeGb: '4.21 GB',
    promptMode: 'chat',
    note: 'Gemma-4-E4B-it-QAT UD-Q4_K_XL (4.21 GB) · ~14–16 tok/s on Radeon 780M · best JA/EN → VI quality, supports glossary & context.',
  },
};

const endpoint = (p: Partial<Endpoint>): Endpoint => ({
  baseUrl: 'http://localhost:8080/v1',
  apiKey: '',
  model: '',
  temperature: 0.2,
  maxTokens: 1024,
  jsonMode: false,
  timeoutSec: 120,
  ...p,
});

export const DEFAULT_SETTINGS: Settings = {
  sourceLang: 'auto',
  targetLang: 'vi',
  local: {
    profile: 'cpu',
    ocrEngine: 'paddle',
    tessPsm: '11',
    detMaxSide: 960,
    detThresh: 0.3,
    boxThresh: 0.5,
    unclipRatio: 1.6,
    minConfidence: 50,
    mergeGap: 0.02,
    modelBaseUrl: '',
    translator: 'bergamot',
    firefoxMlModel: 'nllb',
    llm: endpoint({ baseUrl: 'http://localhost:8080/v1', model: 'qwen2.5-1.5b-instruct' }),
    webgpu: {
      detectorModel: 'int8',
      llmPreset: 'hy-mt3-1.8b',
      customGgufUrl: '',
      nGpuLayers: 99,
      idleUnloadMinutes: 5,
    },
  },
  historyPages: 2,
  dictionary: [],
  siteContext: {},
  ui: {
    hoverButton: true,
    autoTranslate: false,
    minImageSize: 250,
    showOriginalOnHover: true,
    overlay: {
      fontFamily: '"Comic Neue", "Comic Sans MS", "Segoe UI", Arial, sans-serif',
      minFontPx: 8,
      maxFontPx: 22,
      textColor: '#111111',
      bgColor: '#ffffff',
      bgOpacity: 1,
      padding: 3,
      uppercase: false,
    },
  },
};

/** Presets for optional OpenAI-compatible LLM translator */
export const ENDPOINT_PRESETS: Record<string, { baseUrl: string; model: string; note: string }> = {
  'llama.cpp': { baseUrl: 'http://localhost:8080/v1', model: 'local', note: 'llama-server -m model.gguf --port 8080' },
  Ollama: { baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:3b', note: 'Set OLLAMA_ORIGINS="chrome-extension://*,moz-extension://*"' },
  OpenAI: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', note: 'Requires API key' },
  Gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash', note: 'Requires API key' },
};

const KEY = 'settings';

function isObj(v: unknown): v is Record<string, any> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Deep-merge stored settings over defaults so new fields always exist. */
export function mergeDeep<T>(base: T, over: any): T {
  if (!isObj(base) || !isObj(over)) return (over === undefined ? base : over) as T;
  const out: any = { ...base };
  for (const k of Object.keys(over)) {
    if (!(k in (base as any))) continue; // drop removed legacy keys (e.g. mode, vlm)
    const b = (base as any)[k];
    out[k] = isObj(b) && isObj(over[k]) && k !== 'siteContext' ? mergeDeep(b, over[k]) : over[k];
  }
  return out;
}

export async function getSettings(): Promise<Settings> {
  const r = await browser.storage.local.get(KEY);
  const merged = mergeDeep(DEFAULT_SETTINGS, r[KEY]);
  if ((merged.local.translator as string) === 'google-free' || (merged.local.translator as string) === 'libretranslate') {
    merged.local.translator = 'bergamot';
  }
  return merged;
}

export async function saveSettings(s: Settings): Promise<void> {
  await browser.storage.local.set({ [KEY]: s });
}

export async function patchSettings(patch: (s: Settings) => void): Promise<Settings> {
  const s = await getSettings();
  patch(s);
  await saveSettings(s);
  return s;
}

export function onSettingsChanged(cb: (s: Settings) => void): void {
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[KEY]) cb(mergeDeep(DEFAULT_SETTINGS, changes[KEY].newValue));
  });
}

export const LANG_NAMES: Record<string, string> = {
  auto: 'Japanese or English',
  ja: 'Japanese',
  en: 'English',
  vi: 'Vietnamese',
};
