import { browser } from 'wxt/browser';
import { chat } from './openai';
import { parseLooseJson } from './json';
import { LANG_NAMES } from './settings';
import type { Endpoint, LocalTranslator, Settings, WllamaTranslateRequest } from './types';

export function detectLang(text: string): 'ja' | 'en' {
  return /[\u3040-\u30ff\u3400-\u9fff\uff66-\uff9f]/.test(text) ? 'ja' : 'en';
}

export interface TranslateCtx {
  settings: Settings;
  /** Context lines for LLMs: site notes, glossary, previous pages */
  contextText: string;
  /** Chrome built-in Translator API, executed in the content script */
  builtin?: (texts: string[], from: string, to: string) => Promise<string[]>;
  /** Offline Mozilla Bergamot WASM translator (offscreen on Chrome, in-process on Firefox) */
  bergamot?: (texts: string[], from: string, to: string) => Promise<string[]>;
  /** Local WebGPU GGUF translator via @wllama/wllama */
  wllama?: (req: WllamaTranslateRequest) => Promise<string[]>;
  /** Override translator (used when local.profile === 'webgpu') */
  translatorOverride?: LocalTranslator;
}

// ---------------------------------------------------------------- engines

/**
 * Manga English lettering is usually ALL CAPS, which breaks SentencePiece
 * tokenizers in MT models (especially Opus-MT). Convert mostly-uppercase
 * English strings to sentence case while preserving "I" and glossary placeholders.
 */
export function normalizeEnglishCasing(text: string): string {
  const letters = text.match(/[a-zA-Z]/g);
  if (!letters || letters.length < 4) return text;
  const upper = letters.filter((c) => c >= 'A' && c <= 'Z').length;
  if (upper / letters.length < 0.75) return text;
  return text
    .toLowerCase()
    .replace(/(^|[.!?…]\s+)([a-z])/g, (_, p, c) => p + c.toUpperCase())
    .replace(/\bi(?=('m|'ll|'ve|'d|\b))/g, 'I')
    .replace(/\bzx(\d+)q\b/g, (_, n) => `ZX${n}Q`);
}

const OPUS_MODELS: Record<string, string> = {
  'ja>en': 'Xenova/opus-mt-ja-en',
  'en>vi': 'Xenova/opus-mt-en-vi',
};
const NLLB_MODEL = 'Xenova/nllb-200-distilled-600M';
const NLLB_LANGS: Record<string, string> = {
  en: 'eng_Latn',
  ja: 'jpn_Jpan',
  vi: 'vie_Latn',
};
let loadedFirefoxModel = '';

function getFirefoxMl() {
  const ml = (browser as any).trial?.ml;
  if (!ml) {
    throw new Error(
      'Firefox built-in ML (browser.trial.ml) is not available. Grant AI permission in the popup/settings and enable browser.ml.enable + extensions.ml.enabled in about:config (Firefox 134+).',
    );
  }
  return ml;
}

async function firefoxMlRun(texts: string[], modelId: string, opts?: Record<string, any>): Promise<string[]> {
  const ml = getFirefoxMl();
  if (loadedFirefoxModel !== modelId) {
    await ml.createEngine({
      taskName: 'translation',
      modelHub: 'huggingface',
      modelId,
      ...(modelId === NLLB_MODEL ? { dtype: 'q8' } : {}),
    });
    loadedFirefoxModel = modelId;
  }
  // Greedy decoding (num_beams: 1) is ~3x faster on CPU than default beam search.
  const runOpts = { num_beams: 1, max_new_tokens: 128, ...opts };
  const extract = (item: any) => String(item?.translation_text ?? item?.generated_text ?? item ?? '').trim();

  // Try batched inference first (one IPC + batched encoder/decoder pass)
  if (texts.length > 1) {
    try {
      const res = await ml.runEngine({ args: [texts], options: runOpts });
      if (Array.isArray(res) && res.length === texts.length) {
        return res.map(extract);
      }
    } catch {
      // Fall through to sequential calls if this runtime/model doesn't accept array input
    }
  }

  const out: string[] = [];
  for (const t of texts) {
    const res = await ml.runEngine({ args: [t], options: runOpts });
    out.push(extract(Array.isArray(res) ? res[0] : res));
  }
  return out;
}

async function firefoxMl(texts: string[], from: string, to: string, s: Settings): Promise<string[]> {
  if (s.local.firefoxMlModel === 'nllb') {
    const src_lang = NLLB_LANGS[from];
    const tgt_lang = NLLB_LANGS[to];
    if (!src_lang || !tgt_lang) throw new Error(`NLLB does not support ${from}>${to}`);
    return firefoxMlRun(texts, NLLB_MODEL, { src_lang, tgt_lang });
  }
  const key = `${from}>${to}`;
  if (OPUS_MODELS[key]) return firefoxMlRun(texts, OPUS_MODELS[key]);
  // Pivot ja -> en -> vi using the two lightweight Opus-MT models
  if (from === 'ja' && to === 'vi') {
    const en = await firefoxMlRun(texts, OPUS_MODELS['ja>en']);
    return firefoxMlRun(en, OPUS_MODELS['en>vi']);
  }
  throw new Error(`Firefox built-in ML does not have a model configured for ${key}`);
}

function numbered(texts: string[]) {
  return texts.map((t, i) => `${i + 1}. ${t}`).join('\n');
}

function pickArray(v: any, n: number): string[] | null {
  const arr = Array.isArray(v) ? v : v?.translations ?? v?.result ?? v?.lines;
  if (!Array.isArray(arr) || arr.length !== n) return null;
  return arr.map((x: any) => (typeof x === 'string' ? x : x?.translation ?? x?.text ?? String(x)));
}

const VI_PRONOUN_RULE =
  ' For Vietnamese, avoid guessing strict hierarchy pronouns (anh/em/chú/cháu) when speaker relationship is unclear: omit redundant subject pronouns where natural, or use neutral pronouns (tôi/cậu or mình/cậu).';

async function llmTranslate(ep: Endpoint, texts: string[], to: string, ctx: string): Promise<string[]> {
  const viRule = to === 'vi' ? VI_PRONOUN_RULE : '';
  const sys = `You translate manga dialogue into natural ${LANG_NAMES[to]}. The input lines come from OCR and may contain recognition errors; infer the intended meaning. Keep it short and natural, match each speaker's tone.${viRule} Respond ONLY with JSON: {"translations": ["...", ...]} with exactly one entry per input line, same order.`;
  const user = `${ctx ? ctx + '\n\n' : ''}Lines:\n${numbered(texts)}`;
  const out = await chat(ep, [
    { role: 'system', content: sys },
    { role: 'user', content: user },
  ], { json: true });
  const arr = pickArray(parseLooseJson(out), texts.length);
  if (!arr) throw new Error('LLM returned a wrong number of lines');
  return arr;
}

// ---------------------------------------------------------------- public

/** Translate a batch of texts using the configured local translator. */
export async function translateLocal(texts: string[], ctx: TranslateCtx): Promise<{ out: string[]; warnings: string[] }> {
  const s = ctx.settings;
  const to = s.targetLang;
  const warnings: string[] = [];
  if (!texts.length) return { out: [], warnings };

  // group by detected source language so engines get a single language pair
  const langs = texts.map((t) => (s.sourceLang === 'auto' ? detectLang(t) : s.sourceLang));
  const out: string[] = new Array(texts.length);
  const byLang = new Map<string, number[]>();
  langs.forEach((l, i) => {
    if (l === to) out[i] = texts[i];
    else byLang.set(l, [...(byLang.get(l) ?? []), i]);
  });

  const activeTranslator = ctx.translatorOverride ?? s.local.translator;
  for (const [from, idx] of byLang) {
    const rawBatch = idx.map((i) => texts[i]);
    const batch =
      from === 'en' && activeTranslator !== 'llm' && activeTranslator !== 'wllama' && activeTranslator !== 'none'
        ? rawBatch.map(normalizeEnglishCasing)
        : rawBatch;
    let res: string[];
    switch (activeTranslator) {
      case 'bergamot':
        if (!ctx.bergamot) throw new Error('Offline Bergamot translator is not available here');
        res = await ctx.bergamot(batch, from, to);
        break;
      case 'wllama':
        if (!ctx.wllama) throw new Error('Local WebGPU (wllama) translator is not available here');
        res = await ctx.wllama({
          texts: batch,
          from,
          to,
          preset: s.local.webgpu.llmPreset,
          customGgufUrl: s.local.webgpu.customGgufUrl,
          contextText: ctx.contextText,
          nGpuLayers: s.local.webgpu.nGpuLayers,
          idleUnloadMinutes: s.local.webgpu.idleUnloadMinutes,
        });
        break;
      case 'firefox-ml':
        res = await firefoxMl(batch, from, to, s);
        break;
      case 'chrome-builtin':
        if (!ctx.builtin) throw new Error('Chrome built-in translator is not available here');
        res = await ctx.builtin(batch, from, to);
        break;
      case 'llm':
        res = await llmTranslate(s.local.llm, batch, to, ctx.contextText);
        break;
      case 'none':
      default:
        res = batch;
    }
    idx.forEach((i, k) => (out[i] = res[k] ?? ''));
  }

  return { out, warnings };
}
