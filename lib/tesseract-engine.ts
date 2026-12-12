/**
 * Tesseract 5 OCR engine running on CPU via tesseract.js v5 (WASM LSTM).
 * Uses bundled worker, WASM core, and traineddata in public/tesseract/ so
 * zero remote downloads or CDN fetches happen at runtime (MV3 CSP-safe).
 * Runs in Chrome's offscreen document or Firefox's background event page.
 */
import { createWorker, OEM, PSM, type Worker } from 'tesseract.js';
import { browser } from 'wxt/browser';
import type { OcrLine, OcrRequest, OcrResponse, SourceLang } from './types';

function resolveTessLang(lang: SourceLang): string {
  if (lang === 'en') return 'eng';
  if (lang === 'auto') return 'jpn_vert+jpn+eng';
  return 'jpn_vert+jpn';
}

function resolvePsm(psm?: string): PSM {
  switch (psm) {
    case '3':
      return PSM.AUTO;
    case '5':
      return PSM.SINGLE_BLOCK_VERT_TEXT;
    case '6':
      return PSM.SINGLE_BLOCK;
    case '11':
    default:
      return PSM.SPARSE_TEXT;
  }
}

let activeWorker: Worker | null = null;
let activeLang = '';
let activePsm = '';
let chain: Promise<unknown> = Promise.resolve();

async function getWorker(lang: SourceLang, psm?: string): Promise<Worker> {
  const tessLang = resolveTessLang(lang);
  const psmKey = psm || '11';

  if (activeWorker && activeLang === tessLang) {
    if (activePsm !== psmKey) {
      await activeWorker.setParameters({ tessedit_pageseg_mode: resolvePsm(psmKey) });
      activePsm = psmKey;
    }
    return activeWorker;
  }

  if (activeWorker) {
    await activeWorker.terminate().catch(() => {});
    activeWorker = null;
    activeLang = '';
    activePsm = '';
  }

  const workerPath = browser.runtime.getURL('/tesseract/worker.min.js' as any);
  const corePath = browser.runtime
    .getURL('/tesseract/tesseract-core-simd-lstm.wasm.js' as any)
    .replace(/tesseract-core-simd-lstm\.wasm\.js$/, '');
  const langPath = browser.runtime
    .getURL('/tesseract/lang-data/eng.traineddata.gz' as any)
    .replace(/eng\.traineddata\.gz$/, '');

  const worker = await createWorker(tessLang, OEM.LSTM_ONLY, {
    workerPath,
    corePath,
    langPath,
    workerBlobURL: false,
    cacheMethod: 'none',
    gzip: true,
  });

  await worker.setParameters({
    tessedit_pageseg_mode: resolvePsm(psmKey),
    preserve_interword_spaces: '0',
  });

  activeWorker = worker;
  activeLang = tessLang;
  activePsm = psmKey;
  return worker;
}

/** Remove spurious spaces Tesseract inserts between CJK characters. */
function cleanOcrText(text: string, lang: SourceLang): string {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (lang === 'en') return trimmed;
  return trimmed.replace(/(?<=[\u3000-\u9fff\uff00-\uffef])\s+(?=[\u3000-\u9fff\uff00-\uffef])/g, '');
}

async function bitmapToBlob(bmp: ImageBitmap, maxSide: number): Promise<{ blob: Blob; scaleX: number; scaleY: number }> {
  const origW = bmp.width;
  const origH = bmp.height;
  const ratio = maxSide > 0 ? Math.min(1, maxSide / Math.max(origW, origH)) : 1;
  const w = Math.max(1, Math.round(origW * ratio));
  const h = Math.max(1, Math.round(origH * ratio));

  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return { blob, scaleX: origW / w, scaleY: origH / h };
}

async function executeTesseract(bmp: ImageBitmap, req: Omit<OcrRequest, 'dataUrl'>): Promise<OcrResponse> {
  const worker = await getWorker(req.lang, req.tessPsm);
  // Tesseract benefits from higher resolution than DBNet; cap at >= 1600px
  const maxSide = Math.max(req.detMaxSide || 960, 1600);
  const { blob, scaleX, scaleY } = await bitmapToBlob(bmp, maxSide);
  const { data } = await worker.recognize(blob);

  const blocks: OcrLine[] = [];
  for (const line of data.lines ?? []) {
    const text = cleanOcrText(line.text ?? '', req.lang);
    if (!text) continue;
    const { x0, y0, x1, y1 } = line.bbox;
    if (x1 - x0 < 3 || y1 - y0 < 3) continue;
    blocks.push({
      text,
      confidence: line.confidence ?? 0,
      x0: Math.round(x0 * scaleX),
      y0: Math.round(y0 * scaleY),
      x1: Math.round(x1 * scaleX),
      y1: Math.round(y1 * scaleY),
    });
  }

  return { width: bmp.width, height: bmp.height, blocks };
}

/** Fast path when running in the same process (Firefox background page). */
export function runTesseractBitmap(bmp: ImageBitmap, req: Omit<OcrRequest, 'dataUrl'>): Promise<OcrResponse> {
  const job = chain.then(() => executeTesseract(bmp, req));
  chain = job.catch(() => {});
  return job;
}

export function runTesseract(req: OcrRequest): Promise<OcrResponse> {
  const job = chain.then(async () => {
    const blob = await (await fetch(req.dataUrl)).blob();
    const bmp = await createImageBitmap(blob);
    try {
      return await executeTesseract(bmp, req);
    } finally {
      bmp.close();
    }
  });
  chain = job.catch(() => {});
  return job;
}
