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
import type {
  Box,
  GpuInfo,
  ImageSource,
  LocalTranslator,
  OcrEngine,
  OcrRequest,
  OcrResponse,
  PageResult,
  Region,
  Settings,
  WllamaTranslateRequest,
} from './types';
import type { GpuInfoResp, OcrResp, Resp, TranslateResp } from './messages';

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

async function detectRegions(
  bmp: ImageBitmap,
  s: Settings,
  detectOnly = false,
  engineOverride?: OcrEngine,
): Promise<Region[]> {
  const engine: OcrEngine = detectOnly ? 'paddle' : (engineOverride ?? s.local.ocrEngine);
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
    webgpuDetector: s.local.webgpu.detectorModel,
    idleUnloadMinutes: s.local.webgpu.idleUnloadMinutes,
  };
  let res: OcrResponse;
  if (import.meta.env.BROWSER === 'firefox') {
    if (engine === 'tesseract') {
      const { runTesseractBitmap } = await import('./tesseract-engine');
      res = await runTesseractBitmap(bmp, params);
    } else if (engine === 'manga-ocr') {
      const { runMangaOcrBitmap } = await import('./manga-ocr-engine');
      res = await runMangaOcrBitmap(bmp, params);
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
  if (engine === 'manga-ocr') {
    // Bubble detector already returns bubble-level regions in manga reading order.
    const W = Math.max(1, res.width);
    const H = Math.max(1, res.height);
    return res.blocks.map((b) => ({
      box: [b.x0 / W, b.y0 / H, (b.x1 - b.x0) / W, (b.y1 - b.y0) / H] as Box,
      original: b.text,
      translated: '',
      confidence: b.confidence,
    }));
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

async function runWllamaHosted(req: WllamaTranslateRequest): Promise<string[]> {
  if (import.meta.env.BROWSER === 'firefox') {
    const { runWllamaTranslate } = await import('./wllama-engine');
    return runWllamaTranslate(req);
  }
  await ensureOffscreen();
  const r = (await browser.runtime.sendMessage({
    target: 'offscreen',
    type: 'wllama-translate',
    req,
  })) as TranslateResp;
  if (!r) throw new Error('No response from offscreen wllama translator');
  if (!r.ok) throw new Error('wllama failed: ' + r.error);
  return r.data;
}

export async function queryGpuInfo(): Promise<GpuInfo> {
  if (import.meta.env.BROWSER === 'firefox') {
    const { getWebGpuInfo } = await import('./manga-ocr-engine');
    return getWebGpuInfo();
  }
  await ensureOffscreen();
  const r = (await browser.runtime.sendMessage({ target: 'offscreen', type: 'gpu-info' })) as GpuInfoResp;
  if (!r?.ok) return { available: false, shaderF16: false };
  return r.data;
}

export async function downloadAllGpuModels(s: Settings): Promise<void> {
  const { detectorModel, llmPreset, customGgufUrl, nGpuLayers } = s.local.webgpu;
  if (import.meta.env.BROWSER === 'firefox') {
    const [{ preloadMangaOcrModels }, { preloadWllamaModel }] = await Promise.all([
      import('./manga-ocr-engine'),
      import('./wllama-engine'),
    ]);
    await preloadMangaOcrModels(detectorModel);
    await preloadWllamaModel(llmPreset, customGgufUrl, nGpuLayers);
    return;
  }
  await ensureOffscreen();
  const r = (await browser.runtime.sendMessage({
    target: 'offscreen',
    type: 'download-gpu-models',
    detectorModel,
    preset: llmPreset,
    customGgufUrl,
    nGpuLayers,
  })) as Resp<null>;
  if (!r) throw new Error('No response from offscreen model downloader');
  if (!r.ok) throw new Error(r.error);
}

export async function clearAllGpuCaches(): Promise<void> {
  if (import.meta.env.BROWSER === 'firefox') {
    const [{ releaseMangaOcrSessions }, { clearModelCache }, { clearWllamaCache }] = await Promise.all([
      import('./manga-ocr-engine'),
      import('./model-cache'),
      import('./wllama-engine'),
    ]);
    await Promise.all([releaseMangaOcrSessions(), clearModelCache(), clearWllamaCache()]);
    return;
  }
  await ensureOffscreen();
  const r = (await browser.runtime.sendMessage({ target: 'offscreen', type: 'clear-gpu-cache' })) as Resp<null>;
  if (r && !r.ok) throw new Error(r.error);
}

export async function unloadAllGpuModels(): Promise<void> {
  if (import.meta.env.BROWSER === 'firefox') {
    const [{ releaseMangaOcrSessions }, { unloadWllama }] = await Promise.all([
      import('./manga-ocr-engine'),
      import('./wllama-engine'),
    ]);
    await Promise.all([releaseMangaOcrSessions(), unloadWllama()]);
    return;
  }
  await ensureOffscreen();
  await browser.runtime.sendMessage({ target: 'offscreen', type: 'unload-gpu-models' }).catch(() => {});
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

function buildContext(s: Settings, host: string, tabId: number): string {
  const parts: string[] = [];
  const site = s.siteContext[host]?.trim();
  if (site) parts.push('Series context: ' + site);
  const g = glossaryPrompt(activeEntries(s.dictionary, 'term', host));
  if (g) parts.push(g);
  const prev = (history.get(tabId) ?? []).slice(-s.historyPages);
  if (s.historyPages > 0 && prev.length)
    parts.push('Previous pages (already translated, for continuity):\n' + prev.map((p, i) => `[${i + 1}] ${p}`).join('\n'));
  return parts.join('\n\n');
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
  const tOcr = Date.now();
  let useWebGpuProfile = s.local.profile === 'webgpu';
  if (useWebGpuProfile) {
    const gpu = await queryGpuInfo();
    if (!gpu.available) {
      useWebGpuProfile = false;
      warnings.push('WebGPU is not available on this browser/device; falling back to CPU profile.');
    }
  }

  const effectiveProfile = useWebGpuProfile ? 'webgpu' : 'cpu';
  const effectiveOcr: OcrEngine = useWebGpuProfile
    ? s.sourceLang === 'en'
      ? 'paddle'
      : 'manga-ocr'
    : s.local.ocrEngine;
  const effectiveTranslator: LocalTranslator = useWebGpuProfile
    ? s.local.webgpu.llmPreset === 'bergamot'
      ? 'bergamot'
      : 'wllama'
    : s.local.translator;

  console.debug(
    `[MT] start (profile: ${effectiveProfile}, ocr: ${effectiveOcr}, lang: ${s.sourceLang}->${s.targetLang}, translator: ${effectiveTranslator})`,
  );
  let regions: Region[] = await detectRegions(bmp, s, false, effectiveOcr);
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
    contextText: buildContext(s, o.host, o.tabId),
    builtin: o.builtin,
    bergamot: runBergamotHosted,
    wllama: runWllamaHosted,
    translatorOverride: effectiveTranslator,
  };
  const llmish =
    effectiveTranslator === 'llm' ||
    (effectiveTranslator === 'wllama' && s.local.webgpu.llmPreset !== 'hy-mt3-1.8b');
  const inputs = need.map((i) => (llmish ? regions[i].original : prot[i].text));
  const tTr = Date.now();
  const { out, warnings: w } = await translateLocal(inputs, ctx);
  const trMs = Date.now() - tTr;
  console.debug(`[MT] done in ${Date.now() - t0}ms (ocr: ${ocrMs}ms, translate: ${trMs}ms, regions: ${regions.length})`);
  warnings.push(...w);
  need.forEach((i, k) => (regions[i].translated = llmish ? out[k] : prot[i].restore(out[k] ?? '')));
  prot.forEach((p, i) => {
    if (p.exact !== undefined) regions[i].translated = p.exact;
  });

  regions.forEach((r) => {
    let tr = applyReplace(r.translated ?? '', outFix).trim();
    if (s.targetLang === 'vi' && tr) tr = normalizeVietnamesePronouns(tr);
    r.translated = tr;
    r.box = padBox(r.box as Box, bmp.width, bmp.height);
  });
  regions = regions.filter((r) => r.translated);
  return { regions, profile: effectiveProfile, elapsedMs: Date.now() - t0, warnings };
}
