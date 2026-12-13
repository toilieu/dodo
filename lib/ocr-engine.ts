/**
 * PaddleOCR (PP-OCRv4 det + PP-OCRv3/v5 mobile rec) running offline via
 * ONNX Runtime Web (WebGPU when available, automatic fallback to WASM SIMD).
 * Runs in Chrome's offscreen document or Firefox's background event page.
 */
import * as ort from 'onnxruntime-web/webgpu';
import { browser } from 'wxt/browser';
import { fetchCachedBytes, fetchCachedText } from './model-cache';
import type { OcrLine, OcrRequest, OcrResponse } from './types';

function bundledUrl(file: string): string {
  return browser.runtime.getURL(`/models/${file}` as any);
}

function resolveUrls(lang: 'en' | 'ja', baseUrl: string) {
  const b = baseUrl.trim().replace(/\/+$/, '');
  if (!b) {
    return {
      det: bundledUrl('det.onnx'),
      rec: bundledUrl(`rec_${lang}.onnx`),
      dict: bundledUrl(`dict_${lang}.txt`),
    };
  }
  return {
    det: `${b}/det.onnx`,
    rec: `${b}/rec_${lang}.onnx`,
    dict: `${b}/dict_${lang}.txt`,
  };
}

// ------------------------------------------------------------------ ORT setup

let ortReady = false;
let webgpuSupported: boolean | null = null;

function initOrt() {
  if (ortReady) return;
  const base = browser.runtime
    .getURL('/ort/ort-wasm-simd-threaded.asyncify.mjs' as any)
    .replace(/ort-wasm-simd-threaded\.asyncify\.mjs$/, '');
  ort.env.wasm.wasmPaths = base;
  // Extension pages are not cross-origin isolated (no SharedArrayBuffer), so use single-threaded SIMD.
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ortReady = true;
}

async function hasWebGpu(): Promise<boolean> {
  if (webgpuSupported !== null) return webgpuSupported;
  try {
    const gpu = (globalThis.navigator as any)?.gpu;
    if (!gpu?.requestAdapter) {
      webgpuSupported = false;
      return false;
    }
    const adapter = await gpu.requestAdapter();
    webgpuSupported = Boolean(adapter);
  } catch {
    webgpuSupported = false;
  }
  return webgpuSupported;
}

const sessions = new Map<string, ort.InferenceSession>();
const dicts = new Map<string, string[]>();
let chain: Promise<unknown> = Promise.resolve();

async function getSession(url: string): Promise<ort.InferenceSession> {
  let s = sessions.get(url);
  if (s) return s;
  initOrt();
  const bytes = await fetchCachedBytes(url);
  if (await hasWebGpu()) {
    try {
      s = await ort.InferenceSession.create(bytes, {
        executionProviders: ['webgpu', 'wasm'],
        graphOptimizationLevel: 'all',
      });
      console.debug(`[MT] ORT session created with WebGPU: ${url}`);
      sessions.set(url, s);
      return s;
    } catch (e) {
      console.debug('[MT] WebGPU session creation failed, falling back to WASM:', e);
      webgpuSupported = false;
    }
  }
  s = await ort.InferenceSession.create(bytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  sessions.set(url, s);
  return s;
}

async function getDict(url: string): Promise<string[]> {
  let d = dicts.get(url);
  if (d) return d;
  const text = await fetchCachedText(url);
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  // Index 0 is CTC blank token
  d = ['', ...lines];
  dicts.set(url, d);
  return d;
}

// ------------------------------------------------------------------ Canvas helpers

function makeCanvas(w: number, h: number) {
  const c = new OffscreenCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  const ctx = c.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
  return { c, ctx };
}

async function decodeImage(dataUrl: string): Promise<ImageBitmap> {
  const blob = await (await fetch(dataUrl)).blob();
  return createImageBitmap(blob);
}

// ------------------------------------------------------------------ DBNet detection

interface DetBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  score: number;
}

const DET_MEAN = [0.485, 0.456, 0.406];
const DET_STD = [0.229, 0.224, 0.225];

async function detectBoxes(
  bmp: ImageBitmap,
  detSession: ort.InferenceSession,
  opts: { maxSide: number; detThresh: number; boxThresh: number; unclipRatio: number },
): Promise<DetBox[]> {
  const origW = bmp.width;
  const origH = bmp.height;
  const ratio = Math.min(1, opts.maxSide / Math.max(origW, origH));
  const detW = Math.max(32, Math.round((origW * ratio) / 32) * 32);
  const detH = Math.max(32, Math.round((origH * ratio) / 32) * 32);

  const { ctx } = makeCanvas(detW, detH);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, detW, detH);
  ctx.drawImage(bmp, 0, 0, detW, detH);
  const { data } = ctx.getImageData(0, 0, detW, detH);

  // NCHW float32 normalized
  const area = detW * detH;
  const input = new Float32Array(3 * area);
  for (let i = 0; i < area; i++) {
    const p = i * 4;
    input[i] = (data[p] / 255 - DET_MEAN[0]) / DET_STD[0];
    input[area + i] = (data[p + 1] / 255 - DET_MEAN[1]) / DET_STD[1];
    input[2 * area + i] = (data[p + 2] / 255 - DET_MEAN[2]) / DET_STD[2];
  }

  const tensor = new ort.Tensor('float32', input, [1, 3, detH, detW]);
  const outMap = await detSession.run({ [detSession.inputNames[0]]: tensor });
  const probs = outMap[detSession.outputNames[0]].data as Float32Array;

  return postprocessDb(probs, detW, detH, origW, origH, opts);
}

/** Connected-components DBNet post-processing with box unclipping. */
export function postprocessDb(
  probs: Float32Array,
  detW: number,
  detH: number,
  origW: number,
  origH: number,
  opts: { detThresh: number; boxThresh: number; unclipRatio: number },
): DetBox[] {
  const n = detW * detH;
  const visited = new Uint8Array(n);
  const queue = new Int32Array(n);
  const scaleX = origW / detW;
  const scaleY = origH / detH;
  const boxes: DetBox[] = [];

  for (let i = 0; i < n; i++) {
    if (visited[i] || probs[i] < opts.detThresh) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = i;
    visited[i] = 1;

    let minX = detW,
      minY = detH,
      maxX = 0,
      maxY = 0;
    let count = 0;
    let sumProb = 0;

    while (head < tail) {
      const idx = queue[head++];
      const y = (idx / detW) | 0;
      const x = idx - y * detW;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      count++;
      sumProb += probs[idx];

      // 4-connected neighbors
      if (x > 0 && !visited[idx - 1] && probs[idx - 1] >= opts.detThresh) {
        visited[idx - 1] = 1;
        queue[tail++] = idx - 1;
      }
      if (x + 1 < detW && !visited[idx + 1] && probs[idx + 1] >= opts.detThresh) {
        visited[idx + 1] = 1;
        queue[tail++] = idx + 1;
      }
      if (y > 0 && !visited[idx - detW] && probs[idx - detW] >= opts.detThresh) {
        visited[idx - detW] = 1;
        queue[tail++] = idx - detW;
      }
      if (y + 1 < detH && !visited[idx + detW] && probs[idx + detW] >= opts.detThresh) {
        visited[idx + detW] = 1;
        queue[tail++] = idx + detW;
      }
    }

    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    if (bw < 3 || bh < 3 || count < 9) continue;

    // Mean probability inside the component
    const score = sumProb / count;
    if (score < opts.boxThresh) continue;

    // DBNet unclip expansion: d = (area * unclipRatio) / perimeter
    const perim = 2 * (bw + bh);
    const pad = Math.min(Math.min(bw, bh) * 1.2, (bw * bh * Math.max(0.5, opts.unclipRatio)) / perim);

    const x0 = Math.max(0, Math.floor((minX - pad) * scaleX));
    const y0 = Math.max(0, Math.floor((minY - pad) * scaleY));
    const x1 = Math.min(origW, Math.ceil((maxX + 1 + pad) * scaleX));
    const y1 = Math.min(origH, Math.ceil((maxY + 1 + pad) * scaleY));
    if (x1 - x0 < 4 || y1 - y0 < 4) continue;

    boxes.push({ x0, y0, x1, y1, score });
  }

  return boxes;
}

// ------------------------------------------------------------------ CTC Recognition

const REC_H = 48;
const REC_BATCH = 8;

interface CropPrep {
  box: DetBox;
  recW: number;
  vertical: boolean;
}

async function recognizeBoxes(
  bmp: ImageBitmap,
  boxes: DetBox[],
  recSession: ort.InferenceSession,
  dict: string[],
): Promise<OcrLine[]> {
  // Prepare and sort by target width so mini-batches have minimal padding waste
  const items: CropPrep[] = boxes
    .map((box) => {
      const bw = box.x1 - box.x0;
      const bh = box.y1 - box.y0;
      const vertical = bh / bw >= 1.5;
      const cropW = vertical ? bh : bw;
      const cropH = vertical ? bw : bh;
      const recW = Math.min(1280, Math.max(16, Math.round(cropW * (REC_H / cropH))));
      return { box, recW, vertical };
    })
    .sort((a, b) => a.recW - b.recW);

  const reusable = new OffscreenCanvas(320, REC_H);
  const ctx = reusable.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
  const results: OcrLine[] = [];

  for (let start = 0; start < items.length; start += REC_BATCH) {
    const chunk = items.slice(start, start + REC_BATCH);
    const batchSize = chunk.length;
    const maxW = chunk[batchSize - 1].recW;
    // Pad width to multiple of 4 for SIMD alignment
    const padW = Math.ceil(maxW / 4) * 4;
    if (reusable.width < padW) reusable.width = padW;

    const plane = REC_H * padW;
    const input = new Float32Array(batchSize * 3 * plane);

    for (let b = 0; b < batchSize; b++) {
      const { box, recW, vertical } = chunk[b];
      const bw = box.x1 - box.x0;
      const bh = box.y1 - box.y0;

      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, recW, REC_H);
      if (vertical) {
        ctx.save();
        ctx.translate(0, REC_H);
        ctx.rotate(-Math.PI / 2);
        ctx.drawImage(bmp, box.x0, box.y0, bw, bh, 0, 0, REC_H, recW);
        ctx.restore();
      } else {
        ctx.drawImage(bmp, box.x0, box.y0, bw, bh, 0, 0, recW, REC_H);
      }

      const { data } = ctx.getImageData(0, 0, recW, REC_H);
      const batchOff = b * 3 * plane;
      for (let y = 0; y < REC_H; y++) {
        const rowSrc = y * recW * 4;
        const rowDst = y * padW;
        for (let x = 0; x < recW; x++) {
          const p = rowSrc + x * 4;
          const idx = rowDst + x;
          input[batchOff + idx] = (data[p] / 255 - 0.5) / 0.5;
          input[batchOff + plane + idx] = (data[p + 1] / 255 - 0.5) / 0.5;
          input[batchOff + 2 * plane + idx] = (data[p + 2] / 255 - 0.5) / 0.5;
        }
        // Remaining x in [recW, padW) stays 0.0 (neutral gray in [-1, 1], matches PaddleOCR padding)
      }
    }

    const tensor = new ort.Tensor('float32', input, [batchSize, 3, REC_H, padW]);
    const outMap = await recSession.run({ [recSession.inputNames[0]]: tensor });
    const out = outMap[recSession.outputNames[0]];
    const [, steps, classes] = out.dims;
    const logits = out.data as Float32Array;
    const stride = steps * classes;

    for (let b = 0; b < batchSize; b++) {
      const { text, confidence } = ctcDecode(logits.subarray(b * stride, (b + 1) * stride), steps, classes, dict);
      if (!text) continue;
      const box = chunk[b].box;
      results.push({ text, confidence, x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 });
    }
  }

  return results;
}

export function ctcDecode(
  logits: Float32Array,
  steps: number,
  classes: number,
  dict: string[],
): { text: string; confidence: number } {
  let prev = 0;
  let text = '';
  let probSum = 0;
  let charCount = 0;

  for (let t = 0; t < steps; t++) {
    const base = t * classes;
    let bestIdx = 0;
    let bestVal = logits[base];
    for (let c = 1; c < classes; c++) {
      const v = logits[base + c];
      if (v > bestVal) {
        bestVal = v;
        bestIdx = c;
      }
    }
    if (bestIdx !== 0 && bestIdx !== prev) {
      const ch = bestIdx < dict.length ? dict[bestIdx] : ' ';
      text += ch;
      probSum += bestVal;
      charCount++;
    }
    prev = bestIdx;
  }

  const confidence = charCount ? (probSum / charCount) * 100 : 0;
  return { text: text.trim(), confidence };
}

// ------------------------------------------------------------------ Public API

async function executeOcr(bmp: ImageBitmap, req: Omit<OcrRequest, 'dataUrl'>): Promise<OcrResponse> {
  const lang: 'en' | 'ja' = req.lang === 'en' ? 'en' : 'ja';
  const urls = resolveUrls(lang, req.modelBaseUrl);
  const detSession = await getSession(urls.det);
  const boxes = await detectBoxes(bmp, detSession, {
    maxSide: req.detMaxSide,
    detThresh: req.detThresh,
    boxThresh: req.boxThresh,
    unclipRatio: req.unclipRatio,
  });

  let blocks: OcrLine[] = [];
  if (req.detectOnly) {
    blocks = boxes.map((b) => ({ text: '', confidence: b.score * 100, x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 }));
  } else if (boxes.length) {
    const [recSession, dict] = await Promise.all([getSession(urls.rec), getDict(urls.dict)]);
    blocks = await recognizeBoxes(bmp, boxes, recSession, dict);
  }
  return { width: bmp.width, height: bmp.height, blocks };
}

/** Fast path when running in the same process (Firefox background page): avoids PNG encode/decode. */
export function runOcrBitmap(bmp: ImageBitmap, req: Omit<OcrRequest, 'dataUrl'>): Promise<OcrResponse> {
  const job = chain.then(() => executeOcr(bmp, req));
  chain = job.catch(() => {});
  return job;
}

export function runOcr(req: OcrRequest): Promise<OcrResponse> {
  const job = chain.then(async () => {
    const bmp = await decodeImage(req.dataUrl);
    try {
      return await executeOcr(bmp, req);
    } finally {
      bmp.close();
    }
  });
  chain = job.catch(() => {});
  return job;
}
