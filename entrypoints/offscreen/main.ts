// Chrome offscreen document: hosts PaddleOCR / Tesseract (WebGPU/WASM) and
// Mozilla Bergamot offline translator (WASM), since MV3 service workers have
// restricted WASM/Canvas/DOM environments.
import { browser } from 'wxt/browser';
import { runBergamot } from '@/lib/bergamot-engine';
import { runOcr } from '@/lib/ocr-engine';
import { runTesseract } from '@/lib/tesseract-engine';
import type { OffscreenRequest, OcrResp, TranslateResp } from '@/lib/messages';

browser.runtime.onMessage.addListener((msg: any, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return;
  const m = msg as OffscreenRequest;
  if (m.type === 'ocr') {
    const job = m.req.engine === 'tesseract' ? runTesseract(m.req) : runOcr(m.req);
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
  return undefined;
});
