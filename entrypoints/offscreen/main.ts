// Chrome offscreen document: hosts Tesseract 5 / PaddleOCR (WASM),
// since MV3 service workers have restricted WASM/Canvas environments.
import { browser } from 'wxt/browser';
import { runOcr } from '@/lib/ocr-engine';
import { runTesseract } from '@/lib/tesseract-engine';
import type { OffscreenRequest, OcrResp } from '@/lib/messages';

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
  return undefined;
});
