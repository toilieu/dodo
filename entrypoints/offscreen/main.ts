// Chrome offscreen document: hosts PaddleOCR (ONNX Runtime WebAssembly),
// since MV3 service workers have restricted WASM/Canvas environments.
import { browser } from 'wxt/browser';
import { runOcr } from '@/lib/ocr-engine';
import type { OffscreenRequest, OcrResp } from '@/lib/messages';

browser.runtime.onMessage.addListener((msg: any, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return;
  const m = msg as OffscreenRequest;
  if (m.type === 'ocr') {
    runOcr(m.req)
      .then((data) => sendResponse({ ok: true, data } satisfies OcrResp))
      .catch((e) => sendResponse({ ok: false, error: String(e?.message ?? e) } satisfies OcrResp));
    return true;
  }
  return undefined;
});
