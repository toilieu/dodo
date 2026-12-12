import { browser } from 'wxt/browser';
import type { Endpoint, Settings } from './types';

export const DEFAULT_VLM_PROMPT = `You are an expert manga/comic translator and typesetter.
You receive one manga page image. Find every piece of text that a reader needs: speech bubbles, thought bubbles, narration boxes and meaningful sound effects/signs.
For each one, transcribe the original text exactly, then translate it naturally into {TARGET}, keeping the tone, personality and honorific nuance of the speaker. Keep translations concise so they fit in the bubble.
When translating into Vietnamese and speaker hierarchy is unclear, avoid guessing strict pronouns (anh/em/chú/cháu): omit redundant subject pronouns where natural, or use neutral pronouns (tôi/cậu or mình/cậu).
Japanese manga is read right-to-left, top-to-bottom: list regions in reading order.`;

const endpoint = (p: Partial<Endpoint>): Endpoint => ({
  baseUrl: 'http://localhost:8080/v1',
  apiKey: '',
  model: '',
  temperature: 0.2,
  maxTokens: 2048,
  jsonMode: false,
  timeoutSec: 180,
  ...p,
});

export const DEFAULT_SETTINGS: Settings = {
  mode: 'local',
  sourceLang: 'auto',
  targetLang: 'vi',
  local: {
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
    libreUrl: 'http://localhost:5000',
    libreApiKey: '',
    llmRefine: false,
    llm: endpoint({ baseUrl: 'http://localhost:8080/v1', model: 'qwen2.5-1.5b-instruct', maxTokens: 1024 }),
  },
  vlm: {
    endpoint: endpoint({ baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5vl:7b', maxTokens: 4096 }),
    systemPrompt: DEFAULT_VLM_PROMPT,
    extraContext: '',
    boxSource: 'vlm',
    boxFormat: 'norm1000',
    boxOrder: 'xyxy',
    maxImageDim: 1536,
    concurrency: 1,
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

/** Presets for OpenAI-compatible servers */
export const ENDPOINT_PRESETS: Record<string, { baseUrl: string; model: string; note: string }> = {
  'llama.cpp': { baseUrl: 'http://localhost:8080/v1', model: 'local', note: 'llama-server -m model.gguf --mmproj mmproj.gguf --port 8080' },
  Ollama: { baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5vl:7b', note: 'Set OLLAMA_ORIGINS="chrome-extension://*,moz-extension://*"' },
  'LM Studio': { baseUrl: 'http://localhost:1234/v1', model: '', note: 'Enable the local server in LM Studio' },
  OpenAI: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', note: 'Requires API key' },
  OpenRouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'qwen/qwen2.5-vl-72b-instruct', note: 'Requires API key' },
  Gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash', note: 'Requires API key. Gemini boxes: use order y,x,y,x' },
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
    const b = (base as any)[k];
    out[k] = isObj(b) && isObj(over[k]) && k !== 'siteContext' ? mergeDeep(b, over[k]) : over[k];
  }
  return out;
}

export async function getSettings(): Promise<Settings> {
  const r = await browser.storage.local.get(KEY);
  const merged = mergeDeep(DEFAULT_SETTINGS, r[KEY]);
  if ((merged.local.translator as string) === 'google-free') {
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
  en: 'English',
  vi: 'Vietnamese',
  ja: 'Japanese',
  auto: 'the source language',
};
