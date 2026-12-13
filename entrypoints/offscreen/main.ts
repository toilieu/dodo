// Chrome offscreen document: hosts PaddleOCR / Tesseract / Manga-OCR (WebGPU/WASM),
// Mozilla Bergamot (WASM), and @wllama/wllama (WebGPU GGUF), since MV3 service
// workers have restricted WASM/Canvas/WebGPU environments.
import { browser } from 'wxt/browser';
import { runBergamot } from '@/lib/bergamot-engine';
import { getWebGpuInfo, preloadMangaOcrModels, releaseMangaOcrSessions, runMangaOcr } from '@/lib/manga-ocr-engine';
import { clearModelCache } from '@/lib/model-cache';
import { runOcr } from '@/lib/ocr-engine';
import { runTesseract } from '@/lib/tesseract-engine';
import { clearWllamaCache, preloadWllamaModel, runWllamaTranslate, unloadWllama } from '@/lib/wllama-engine';
import type { GpuInfoResp, OffscreenRequest, OcrResp, Resp, TranslateResp } from '@/lib/messages';

browser.runtime.onMessage.addListener((msg: any, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return;
  const m = msg as OffscreenRequest;

  if (m.type === 'ocr') {
    const job =
      m.req.engine === 'tesseract'
        ? runTesseract(m.req)
        : m.req.engine === 'manga-ocr'
          ? runMangaOcr(m.req)
          : runOcr(m.req);
    job
      .then((data) => sendResponse({ ok: true, data } satisfies OcrResp))
      .catch((e) => sendResponse({ ok: false, error: String(e?.message ?? e) } satisfies OcrResp));
    return true;
  }

  if (m.type === 'bergamot-translate') {
    runBergamot(m.texts, m.from, m.to)
      .then((data) => sendResponse({ ok: true, data } satisfies TranslateResp))
      .catch((e) => sendResponse({ ok: false, error: String(e?.message ?? e) } satisfies TranslateResp));
    return true;
  }

  if (m.type === 'wllama-translate') {
    runWllamaTranslate(m.req)
      .then((data) => sendResponse({ ok: true, data } satisfies TranslateResp))
      .catch((e) => sendResponse({ ok: false, error: String(e?.message ?? e) } satisfies TranslateResp));
    return true;
  }

  if (m.type === 'gpu-info') {
    getWebGpuInfo()
      .then((data) => sendResponse({ ok: true, data } satisfies GpuInfoResp))
      .catch((e) => sendResponse({ ok: false, error: String(e?.message ?? e) } satisfies GpuInfoResp));
    return true;
  }

  if (m.type === 'download-gpu-models') {
    (async () => {
      await preloadMangaOcrModels(m.detectorModel);
      await preloadWllamaModel(m.preset, m.customGgufUrl, m.nGpuLayers);
    })()
      .then(() => sendResponse({ ok: true, data: null } satisfies Resp<null>))
      .catch((e) => sendResponse({ ok: false, error: String(e?.message ?? e) } satisfies Resp<null>));
    return true;
  }

  if (m.type === 'clear-gpu-cache') {
    Promise.all([releaseMangaOcrSessions(), clearModelCache(), clearWllamaCache()])
      .then(() => sendResponse({ ok: true, data: null } satisfies Resp<null>))
      .catch((e) => sendResponse({ ok: false, error: String(e?.message ?? e) } satisfies Resp<null>));
    return true;
  }

  if (m.type === 'unload-gpu-models') {
    Promise.all([releaseMangaOcrSessions(), unloadWllama()])
      .then(() => sendResponse({ ok: true, data: null } satisfies Resp<null>))
      .catch((e) => sendResponse({ ok: false, error: String(e?.message ?? e) } satisfies Resp<null>));
    return true;
  }

  return undefined;
});
