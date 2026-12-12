/**
 * The translation pipeline. Runs in the background (service worker on Chrome,
 * event page on Firefox).
 */
import { browser } from 'wxt/browser';
import { activeEntries, applyReplace, glossaryPrompt, protectTerms } from './dictionary';
import { cropDataUrl, loadBitmap, renderScaled } from './image';
import { groupOcr, padBox } from './ocr-grouping';
import {
  builtinTransliterationTerms,
  isGarbageOcr,
  normalizeOcrText,
  normalizeVietnamesePronouns,
  shouldSkipStandalone,
} from './text-normalize';
import { translateLocal, type TranslateCtx } from './translate';
import { runVlm } from './vlm';
import type { OcrRequest, OcrResponse, PageResult, Region, Settings, ImageSource, Box } from './types';
import type { OcrResp, TranslateResp } from './messages';

export class PipelineError extends Error {
  constructor(message: string, public code: string) {
    super(message);
  }
}

// ------------------------------------------------------------------ OCR host

let creatingOffscreen: Promise<void> | null = null;

async function ensureOffscreen() {
  const chromeApi = (globalThis as any).chrome;
  const ctxs = await chromeApi.runtime.getContexts?.({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (ctxs?.length) return;
  creatingOffscreen ??= chromeApi.offscreen
    .createDocument({
      url: browser.runtime.getURL('/offscreen.html'),
      reasons: ['WORKERS'],
      justification: 'Run PaddleOCR (ONNX Runtime WebAssembly) on CPU',
    })
    .catch((e: any) => {
      if (!String(e?.message).includes('single offscreen')) throw e;
    })
    .finally(() => (creatingOffscreen = null));
  await creatingOffscreen;
}

async function detectRegions(bmp: ImageBitmap, s: Settings, detectOnly = false): Promise<Region[]> {
  const engine = detectOnly ? 'paddle' : s.local.ocrEngine;
  const params: Omit<OcrRequest, 'dataUrl'> = {
    lang: s.sourceLang,
    engine,
    tessPsm: s.local.tessPsm,
    detMaxSide: s.local.detMaxSide,
    detThresh: s.local.detThresh,
    boxThresh: s.local.boxThresh,
    unclipRatio: s.local.unclipRatio,
    modelBaseUrl: s.local.modelBaseUrl,
    detectOnly,
  };
  let res: OcrResponse;
  if (import.meta.env.BROWSER === 'firefox') {
    if (engine === 'tesseract') {
      const { runTesseractBitmap } = await import('./tesseract-engine');
      res = await runTesseractBitmap(bmp, params);
    } else {
      const { runOcrBitmap } = await import('./ocr-engine');
      res = await runOcrBitmap(bmp, params);
    }
  } else {
    const img = await renderScaled(bmp, { maxDim: Math.max(s.local.detMaxSide * 2, 2000), type: 'image/jpeg', quality: 0.92 });
    await ensureOffscreen();
    const r = (await browser.runtime.sendMessage({
      target: 'offscreen',
      type: 'ocr',
      req: { ...params, dataUrl: img.dataUrl },
    })) as OcrResp;
    if (!r) throw new Error('No response from OCR document');
    if (!r.ok) throw new Error('OCR failed: ' + r.error);
    res = r.data;
  }
  return groupOcr(res.blocks, res.width, res.height, {
    minConfidence: s.local.minConfidence,
    mergeGap: s.local.mergeGap,
    lang: s.sourceLang,
    skipNoiseFilter: detectOnly,
  });
}

async function runBergamotHosted(texts: string[], from: string, to: string): Promise<string[]> {
  if (import.meta.env.BROWSER === 'firefox') {
    const { runBergamot } = await import('./bergamot-engine');
    return runBergamot(texts, from, to);
  }
  await ensureOffscreen();
  const r = (await browser.runtime.sendMessage({
    target: 'offscreen',
    type: 'bergamot-translate',
    texts,
    from,
    to,
  })) as TranslateResp;
  if (!r) throw new Error('No response from offscreen Bergamot translator');
  if (!r.ok) throw new Error('Bergamot failed: ' + r.error);
  return r.data;
}

// ------------------------------------------------------------------ image acquisition

let ruleId = 1000;

/** Fetch an image from the extension context, spoofing Referer when possible (many manga CDNs check it). */
async function fetchImage(url: string, pageUrl: string): Promise<Blob> {
  const dnr = (browser as any).declarativeNetRequest;
  const id = ++ruleId;
  let ruleAdded = false;
  try {
    const host = new URL(url).hostname;
    if (dnr?.updateSessionRules && pageUrl) {
      await dnr.updateSessionRules({
        removeRuleIds: [id],
        addRules: [
          {
            id,
            priority: 1,
            action: {
              type: 'modifyHeaders',
              requestHeaders: [{ header: 'Referer', operation: 'set', value: pageUrl }],
            },
            condition: { requestDomains: [host], tabIds: [-1], resourceTypes: ['xmlhttprequest', 'other'] },
          },
        ],
      });
      ruleAdded = true;
    }
  } catch (e) {
    console.debug('[MT] referer rule failed', e);
  }
  try {
    const res = await fetch(url, { credentials: 'include', cache: 'force-cache', signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new PipelineError(`Image HTTP ${res.status}`, 'FETCH_FAILED');
    const blob = await res.blob();
    if (!blob.type.startsWith('image/') && blob.size < 1000) throw new PipelineError('Not an image', 'FETCH_FAILED');
    return blob;
  } catch (e: any) {
    if (e instanceof PipelineError) throw e;
    throw new PipelineError(String(e?.message ?? e), 'FETCH_FAILED');
  } finally {
    if (ruleAdded) dnr.updateSessionRules({ removeRuleIds: [id] }).catch(() => {});
  }
}

export async function acquire(source: ImageSource, windowId?: number): Promise<ImageBitmap> {
  switch (source.kind) {
    case 'dataUrl':
      return loadBitmap(source.dataUrl);
    case 'url': {
      const blob = await fetchImage(source.url, source.pageUrl);
      try {
        return await createImageBitmap(blob);
      } catch {
        throw new PipelineError('Cannot decode image', 'FETCH_FAILED');
      }
    }
    case 'capture': {
      const shot = await browser.tabs.captureVisibleTab(windowId as number, { format: 'png' });
      return loadBitmap(await cropDataUrl(shot, source.rect, source.dpr));
    }
  }
}

// ------------------------------------------------------------------ context / history

const history = new Map<number, string[]>();

export function rememberPage(tabId: number, regions: Region[]) {
  const text = regions.map((r) => r.translated).filter(Boolean).join(' / ');
  if (!text) return;
  const h = history.get(tabId) ?? [];
  h.push(text.slice(0, 800));
  while (h.length > 10) h.shift();
  history.set(tabId, h);
}

export function clearHistory(tabId: number) {
  history.delete(tabId);
}

function buildContext(s: Settings, host: string, tabId: number, includeExtra: boolean): string {
  const parts: string[] = [];
  if (includeExtra && s.vlm.extraContext.trim()) parts.push('Notes: ' + s.vlm.extraContext.trim());
  const site = s.siteContext[host]?.trim();
  if (site) parts.push('Series context: ' + site);
  const g = glossaryPrompt(activeEntries(s.dictionary, 'term', host));
  if (g) parts.push(g);
  const prev = (history.get(tabId) ?? []).slice(-s.historyPages);
  if (s.historyPages > 0 && prev.length)
    parts.push('Previous pages (already translated, for continuity):\n' + prev.map((p, i) => `[${i + 1}] ${p}`).join('\n'));
  return parts.join('\n\n');
}

// ------------------------------------------------------------------ concurrency

let active = 0;
const waiters: Array<() => void> = [];
async function withSlot<T>(limit: number, fn: () => Promise<T>): Promise<T> {
  while (active >= Math.max(1, limit)) await new Promise<void>((r) => waiters.push(r));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiters.shift()?.();
  }
}

// ------------------------------------------------------------------ main

export interface ProcessOpts {
  settings: Settings;
  host: string;
  tabId: number;
  builtin?: TranslateCtx['builtin'];
}

export async function processBitmap(bmp: ImageBitmap, o: ProcessOpts): Promise<PageResult> {
  const s = o.settings;
  const t0 = Date.now();
  const warnings: string[] = [];
  const ocrFix = activeEntries(s.dictionary, 'ocr', o.host);
  const terms = activeEntries(s.dictionary, 'term', o.host);
  const outFix = activeEntries(s.dictionary, 'output', o.host);
  let regions: Region[];

  if (s.mode === 'local') {
    const tOcr = Date.now();
    console.debug(`[MT] local start (ocr: ${s.local.ocrEngine}, lang: ${s.sourceLang}->${s.targetLang}, translator: ${s.local.translator})`);
    regions = await detectRegions(bmp, s);
    const ocrMs = Date.now() - tOcr;
    const rawCount = regions.length;
    regions.forEach((r) => {
      r.original = normalizeOcrText(r.original, s.sourceLang);
      r.original = applyReplace(r.original, ocrFix);
    });
    regions = regions.filter((r) => {
      const orig = r.original.trim();
      return Boolean(orig) && !isGarbageOcr(orig, s.sourceLang) && !shouldSkipStandalone(orig, s.sourceLang);
    });
    console.debug(`[MT] OCR done in ${ocrMs}ms (${rawCount} raw -> ${regions.length} kept regions)`);
    const allTerms = [...terms, ...builtinTransliterationTerms(s.sourceLang)];
    const prot = regions.map((r) => protectTerms(r.original, allTerms));
    const need = prot.map((p, i) => (p.exact === undefined ? i : -1)).filter((i) => i >= 0);
    const ctx: TranslateCtx = {
      settings: s,
      contextText: buildContext(s, o.host, o.tabId, false),
      builtin: o.builtin,
      bergamot: runBergamotHosted,
    };
    // LLM-based translators get raw text + glossary in the prompt; MT engines get placeholders
    const llmish = s.local.translator === 'llm';
    const inputs = need.map((i) => (llmish ? regions[i].original : prot[i].text));
    const tTr = Date.now();
    const { out, warnings: w } = await translateLocal(inputs, ctx);
    const trMs = Date.now() - tTr;
    console.debug(`[MT] local done in ${Date.now() - t0}ms (ocr: ${ocrMs}ms, translate: ${trMs}ms, regions: ${regions.length})`);
    warnings.push(...w);
    need.forEach((i, k) => (regions[i].translated = llmish ? out[k] : prot[i].restore(out[k] ?? '')));
    prot.forEach((p, i) => {
      if (p.exact !== undefined) regions[i].translated = p.exact;
    });
  } else {
    let hints: Region[] | undefined;
    if (s.vlm.boxSource === 'paddle') {
      hints = await detectRegions(bmp, s, true);
      if (!hints.length) return { regions: [], mode: s.mode, elapsedMs: Date.now() - t0, warnings: ['No text detected by PaddleOCR'] };
    }
    const img = await renderScaled(bmp, { maxDim: s.vlm.maxImageDim, type: 'image/jpeg', quality: 0.9 });
    regions = await withSlot(s.vlm.concurrency, () =>
      runVlm(s, {
        dataUrl: img.dataUrl,
        width: img.width,
        height: img.height,
        contextText: buildContext(s, o.host, o.tabId, true),
        hints,
      }),
    );
    regions = regions.filter((r) => {
      const orig = normalizeOcrText(r.original ?? '', s.sourceLang);
      if (!orig) return true;
      return !isGarbageOcr(orig, s.sourceLang) && !shouldSkipStandalone(orig, s.sourceLang);
    });
  }

  regions.forEach((r) => {
    let tr = applyReplace(r.translated ?? '', outFix).trim();
    if (s.targetLang === 'vi' && tr) tr = normalizeVietnamesePronouns(tr);
    r.translated = tr;
    r.box = padBox(r.box as Box, bmp.width, bmp.height);
  });
  regions = regions.filter((r) => r.translated);
  return { regions, mode: s.mode, elapsedMs: Date.now() - t0, warnings };
}
