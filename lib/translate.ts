import { chat } from './openai';
import { parseLooseJson } from './json';
import { LANG_NAMES } from './settings';
import type { Endpoint, Settings } from './types';

export function detectLang(text: string): 'ja' | 'en' {
  return /[\u3040-\u30ff\u3400-\u9fff\uff66-\uff9f]/.test(text) ? 'ja' : 'en';
}

export interface TranslateCtx {
  settings: Settings;
  /** Context lines for LLMs: site notes, glossary, previous pages */
  contextText: string;
  /** Chrome built-in Translator API, executed in the content script */
  builtin?: (texts: string[], from: string, to: string) => Promise<string[]>;
}

// ---------------------------------------------------------------- engines

async function libre(texts: string[], from: string, to: string, s: Settings): Promise<string[]> {
  const base = s.local.libreUrl.replace(/\/+$/, '');
  const res = await fetch(`${base}/translate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: texts, source: from, target: to, format: 'text', api_key: s.local.libreApiKey || undefined }),
  });
  if (!res.ok) throw new Error(`LibreTranslate HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  const t = data.translatedText;
  return Array.isArray(t) ? t : [t];
}

async function googleFree(texts: string[], from: string, to: string): Promise<string[]> {
  return Promise.all(
    texts.map(async (q) => {
      const u = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${from}&tl=${to}&dt=t&q=${encodeURIComponent(q)}`;
      const res = await fetch(u);
      if (!res.ok) throw new Error(`Google HTTP ${res.status}`);
      const data = await res.json();
      return (data?.[0] ?? []).map((x: any) => x?.[0] ?? '').join('');
    }),
  );
}

function numbered(texts: string[]) {
  return texts.map((t, i) => `${i + 1}. ${t}`).join('\n');
}

function pickArray(v: any, n: number): string[] | null {
  const arr = Array.isArray(v) ? v : v?.translations ?? v?.result ?? v?.lines;
  if (!Array.isArray(arr) || arr.length !== n) return null;
  return arr.map((x: any) => (typeof x === 'string' ? x : x?.translation ?? x?.text ?? String(x)));
}

async function llmTranslate(ep: Endpoint, texts: string[], to: string, ctx: string): Promise<string[]> {
  const sys = `You translate manga dialogue into natural ${LANG_NAMES[to]}. The input lines come from OCR and may contain recognition errors; infer the intended meaning. Keep it short and natural, match each speaker's tone. Respond ONLY with JSON: {"translations": ["...", ...]} with exactly one entry per input line, same order.`;
  const user = `${ctx ? ctx + '\n\n' : ''}Lines:\n${numbered(texts)}`;
  const out = await chat(ep, [
    { role: 'system', content: sys },
    { role: 'user', content: user },
  ], { json: true });
  const arr = pickArray(parseLooseJson(out), texts.length);
  if (!arr) throw new Error('LLM returned a wrong number of lines');
  return arr;
}

/** Use a small LLM to polish machine translation with page context. Falls back to MT on any error. */
async function llmRefine(ep: Endpoint, src: string[], mt: string[], to: string, ctx: string): Promise<string[]> {
  const sys = `You are a manga translation editor. You get OCR'd source lines (may contain OCR errors) and a rough machine translation into ${LANG_NAMES[to]}. Fix mistranslations using the context of the whole page, make the dialogue natural and concise, keep names consistent. Respond ONLY with JSON: {"translations": ["...", ...]} with exactly one entry per line, same order.`;
  const lines = src.map((s, i) => `${i + 1}. SRC: ${s}\n   MT: ${mt[i]}`).join('\n');
  const out = await chat(ep, [
    { role: 'system', content: sys },
    { role: 'user', content: `${ctx ? ctx + '\n\n' : ''}${lines}` },
  ], { json: true });
  return pickArray(parseLooseJson(out), src.length) ?? mt;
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

  for (const [from, idx] of byLang) {
    const batch = idx.map((i) => texts[i]);
    let res: string[];
    switch (s.local.translator) {
      case 'libretranslate':
        res = await libre(batch, from, to, s);
        break;
      case 'google-free':
        res = await googleFree(batch, from, to);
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

  if (s.local.llmRefine && s.local.translator !== 'llm' && s.local.translator !== 'none') {
    try {
      const refined = await llmRefine(s.local.llm, texts, out, to, ctx.contextText);
      refined.forEach((r, i) => (out[i] = r));
    } catch (e: any) {
      warnings.push('LLM refine failed: ' + (e?.message ?? e));
    }
  }
  return { out, warnings };
}
