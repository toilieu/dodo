/**
 * WebGPU-accelerated Comic Text & Bubble Detector (RT-DETR v2) +
 * Manga-OCR (ViT encoder + BERT decoder) running 100% offline in the browser
 * via ONNX Runtime Web (WebGPU with automatic WASM fallback).
 *
 * Models are downloaded on-demand from Hugging Face and cached in IndexedDB.
 */
import * as ort from 'onnxruntime-web/webgpu';
import { browser } from 'wxt/browser';
import { fetchCachedBytes, fetchCachedText } from './model-cache';
import type { GpuInfo, OcrLine, OcrRequest, OcrResponse, WebGpuDetectorModel } from './types';

const DETECTOR_URLS: Record<WebGpuDetectorModel, string> = {
  int8: 'https://huggingface.co/ogkalu/comic-text-and-bubble-detector/resolve/main/detector_int8.onnx',
  'v4-s-int8': 'https://huggingface.co/ogkalu/comic-text-and-bubble-detector/resolve/main/detector-v4-s_int8.onnx',
};

const MANGA_OCR_ENC_FP16 =
  'https://huggingface.co/onnx-community/manga-ocr-base-ONNX/resolve/main/onnx/encoder_model_fp16.onnx';
const MANGA_OCR_ENC_INT8 =
  'https://huggingface.co/onnx-community/manga-ocr-base-ONNX/resolve/main/onnx/encoder_model_int8.onnx';
// Use int8 decoder (29.6 MB): fp16 decoder in upstream repo has an ONNX Cast type mismatch.
const MANGA_OCR_DEC_INT8 =
  'https://huggingface.co/onnx-community/manga-ocr-base-ONNX/resolve/main/onnx/decoder_model_int8.onnx';
const MANGA_OCR_VOCAB =
  'https://huggingface.co/kha-white/manga-ocr-base/resolve/main/vocab.txt';

const DET_LABELS = ['bubble', 'text_bubble', 'text_free'] as const;
const CLS_ID = 2;
const SEP_ID = 3;

let ortReady = false;
let cachedGpuInfo: GpuInfo | null = null;
const sessions = new Map<string, ort.InferenceSession>();
let cachedVocab: string[] | null = null;
let chain: Promise<unknown> = Promise.resolve();
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function initOrt() {
  if (ortReady) return;
  const base = browser.runtime
    .getURL('/ort/ort-wasm-simd-threaded.asyncify.wasm' as any)
    .replace(/ort-wasm-simd-threaded\.asyncify\.wasm$/, '');
  ort.env.wasm.wasmPaths = base;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ortReady = true;
}

export async function getWebGpuInfo(): Promise<GpuInfo> {
  if (cachedGpuInfo) return cachedGpuInfo;
  try {
    const gpu = (globalThis.navigator as any)?.gpu;
    if (!gpu?.requestAdapter) {
      cachedGpuInfo = { available: false, shaderF16: false };
      return cachedGpuInfo;
    }
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      cachedGpuInfo = { available: false, shaderF16: false };
      return cachedGpuInfo;
    }
    const info = adapter.info ?? (adapter.requestAdapterInfo ? await adapter.requestAdapterInfo() : {});
    cachedGpuInfo = {
      available: true,
      shaderF16: Boolean(adapter.features?.has?.('shader-f16')),
      vendor: info?.vendor || undefined,
      architecture: info?.architecture || undefined,
      maxBufferSize: adapter.limits?.maxBufferSize || undefined,
    };
  } catch {
    cachedGpuInfo = { available: false, shaderF16: false };
  }
  return cachedGpuInfo;
}

let lastProgressAt = 0;
function reportProgress(model: string, loaded: number, total: number, done = false) {
  const now = Date.now();
  if (!done && now - lastProgressAt < 200) return;
  lastProgressAt = now;
  browser.runtime
    .sendMessage({ type: 'model-download-progress', progress: { model, loaded, total, done } })
    .catch(() => {});
}

async function getSession(url: string, label: string): Promise<ort.InferenceSession> {
  const existing = sessions.get(url);
  if (existing) return existing;
  initOrt();
  const bytes = await fetchCachedBytes(url, (loaded, total) => reportProgress(label, loaded, total, false));
  reportProgress(label, bytes.byteLength, bytes.byteLength, true);

  const gpu = await getWebGpuInfo();
  if (gpu.available) {
    try {
      const s = await ort.InferenceSession.create(bytes, {
        executionProviders: ['webgpu', 'wasm'],
        graphOptimizationLevel: 'all',
      });
      console.debug(`[MT] Manga-OCR ORT session created (WebGPU): ${label}`);
      sessions.set(url, s);
      return s;
    } catch (e) {
      console.debug(`[MT] WebGPU session failed for ${label}, falling back to WASM:`, e);
    }
  }
  const s = await ort.InferenceSession.create(bytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  sessions.set(url, s);
  return s;
}

async function getVocab(): Promise<string[]> {
  if (cachedVocab) return cachedVocab;
  const text = await fetchCachedText(MANGA_OCR_VOCAB);
  cachedVocab = text.split(/\r?\n/);
  return cachedVocab;
}

export async function releaseMangaOcrSessions(): Promise<void> {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  for (const [, sess] of sessions) {
    try {
      await sess.release();
    } catch {}
  }
  sessions.clear();
  console.debug('[MT] Released Manga-OCR WebGPU sessions');
}

function scheduleIdleUnload(minutes: number) {
  if (idleTimer) clearTimeout(idleTimer);
  if (!minutes || minutes <= 0) return;
  idleTimer = setTimeout(() => {
    chain = chain.then(() => releaseMangaOcrSessions()).catch(() => {});
  }, minutes * 60_000);
}

interface RawBox {
  label: string;
  score: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function iou(a: RawBox, b: RawBox): number {
  const ix0 = Math.max(a.x0, b.x0);
  const iy0 = Math.max(a.y0, b.y0);
  const ix1 = Math.min(a.x1, b.x1);
  const iy1 = Math.min(a.y1, b.y1);
  const inter = Math.max(0, ix1 - ix0) * Math.max(0, iy1 - iy0);
  if (!inter) return 0;
  const areaA = (a.x1 - a.x0) * (a.y1 - a.y0);
  const areaB = (b.x1 - b.x0) * (b.y1 - b.y0);
  return inter / (areaA + areaB - inter);
}

function dedupeBoxes(boxes: RawBox[], thresh = 0.65): RawBox[] {
  const sorted = [...boxes].sort((a, b) => b.score - a.score);
  const kept: RawBox[] = [];
  for (const b of sorted) {
    if (kept.every((k) => iou(k, b) < thresh)) kept.push(b);
  }
  return kept;
}

async function detectBubbles(
  bmp: ImageBitmap,
  detectorModel: WebGpuDetectorModel,
  scoreThresh: number,
): Promise<RawBox[]> {
  const url = DETECTOR_URLS[detectorModel] ?? DETECTOR_URLS.int8;
  const det = await getSession(url, `Bubble Detector (${detectorModel})`);
  const W = bmp.width;
  const H = bmp.height;

  const c = new OffscreenCanvas(640, 640);
  const ctx = c.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
  ctx.drawImage(bmp, 0, 0, 640, 640);
  const rgba = ctx.getImageData(0, 0, 640, 640).data;
  const plane = 640 * 640;
  const input = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    input[i] = rgba[i * 4] / 255;
    input[plane + i] = rgba[i * 4 + 1] / 255;
    input[2 * plane + i] = rgba[i * 4 + 2] / 255;
  }

  let out: ort.InferenceSession.OnnxValueMapType;
  try {
    out = await det.run({
      images: new ort.Tensor('float32', input, [1, 3, 640, 640]),
      orig_target_sizes: new ort.Tensor('int64', BigInt64Array.from([BigInt(W), BigInt(H)]), [1, 2]),
    });
  } catch (e) {
    // Fallback to WASM if WebGPU lacks an op (e.g. older ORT/driver)
    console.debug('[MT] Bubble detector WebGPU run failed, retrying on WASM:', e);
    const bytes = await fetchCachedBytes(url);
    const wasmDet = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
    sessions.set(url, wasmDet);
    out = await wasmDet.run({
      images: new ort.Tensor('float32', input, [1, 3, 640, 640]),
      orig_target_sizes: new ort.Tensor('int64', BigInt64Array.from([BigInt(W), BigInt(H)]), [1, 2]),
    });
  }

  const labels = out.labels.data as BigInt64Array | Int32Array;
  const pboxes = out.boxes.data as Float32Array;
  const scores = out.scores.data as Float32Array;
  const boxes: RawBox[] = [];
  for (let i = 0; i < scores.length; i++) {
    const s = Number(scores[i]);
    if (s < scoreThresh) continue;
    const lbl = DET_LABELS[Number(labels[i])] ?? String(labels[i]);
    const x0 = Math.max(0, Math.round(pboxes[i * 4]));
    const y0 = Math.max(0, Math.round(pboxes[i * 4 + 1]));
    const x1 = Math.min(W, Math.round(pboxes[i * 4 + 2]));
    const y1 = Math.min(H, Math.round(pboxes[i * 4 + 3]));
    if (x1 - x0 < 10 || y1 - y0 < 10) continue;
    boxes.push({ label: lbl, score: s, x0, y0, x1, y1 });
  }

  let textBoxes = boxes.filter((b) => b.label === 'text_bubble' || b.label === 'text_free');
  if (!textBoxes.length) textBoxes = boxes;
  textBoxes = dedupeBoxes(textBoxes);

  // Manga reading order: right-to-left, top-to-bottom
  textBoxes.sort((a, b) => {
    const yDiff = Math.abs(a.y0 - b.y0);
    if (yDiff < Math.min(a.y1 - a.y0, b.y1 - b.y0) * 0.6) return b.x0 - a.x0;
    return a.y0 - b.y0;
  });
  return textBoxes;
}

async function recognizeCrop(
  bmp: ImageBitmap,
  box: RawBox,
  enc: ort.InferenceSession,
  dec: ort.InferenceSession,
  vocab: string[],
): Promise<string> {
  const pad = 6;
  const x = Math.max(0, box.x0 - pad);
  const y = Math.max(0, box.y0 - pad);
  const w = Math.min(bmp.width - x, box.x1 - box.x0 + pad * 2);
  const h = Math.min(bmp.height - y, box.y1 - box.y0 + pad * 2);

  const cc = new OffscreenCanvas(224, 224);
  const cctx = cc.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
  cctx.fillStyle = '#ffffff';
  cctx.fillRect(0, 0, 224, 224);
  cctx.drawImage(bmp, x, y, w, h, 0, 0, 224, 224);
  const rgba = cctx.getImageData(0, 0, 224, 224).data;
  const plane = 224 * 224;
  const pix = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    const g = (0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]) / 255;
    const norm = (g - 0.5) / 0.5;
    pix[i] = norm;
    pix[plane + i] = norm;
    pix[2 * plane + i] = norm;
  }

  const encOut = await enc.run({
    [enc.inputNames[0]]: new ort.Tensor('float32', pix, [1, 3, 224, 224]),
  });
  const hidden = encOut[enc.outputNames[0]];

  const ids: number[] = [CLS_ID];
  const maxTokens = 80;
  for (let step = 0; step < maxTokens; step++) {
    const decOut = await dec.run({
      input_ids: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
      encoder_hidden_states: hidden,
    });
    const logits = decOut.logits;
    const vocabSize = logits.dims[2];
    const offset = (ids.length - 1) * vocabSize;
    const data = logits.data as Float32Array;
    let bestId = 0;
    let bestVal = -Infinity;
    for (let v = 0; v < vocabSize; v++) {
      const val = data[offset + v];
      if (val > bestVal) {
        bestVal = val;
        bestId = v;
      }
    }
    if (bestId === SEP_ID) break;
    ids.push(bestId);
  }

  return ids
    .slice(1)
    .map((id) => {
      const t = vocab[id] ?? '';
      return t.startsWith('[') && t.endsWith(']') ? '' : t.replace(/^##/, '');
    })
    .join('')
    .replace(/\s+/g, '');
}

async function execBitmap(bmp: ImageBitmap, req: Omit<OcrRequest, 'dataUrl'>): Promise<OcrResponse> {
  const detectorModel = req.webgpuDetector ?? 'int8';
  const scoreThresh = Math.min(Math.max(req.boxThresh || 0.45, 0.25), 0.85);
  const boxes = await detectBubbles(bmp, detectorModel, scoreThresh);

  if (req.detectOnly) {
    scheduleIdleUnload(req.idleUnloadMinutes ?? 5);
    return {
      width: bmp.width,
      height: bmp.height,
      blocks: boxes.map((b) => ({
        text: '',
        confidence: Math.round(b.score * 100),
        x0: b.x0,
        y0: b.y0,
        x1: b.x1,
        y1: b.y1,
      })),
    };
  }

  const gpu = await getWebGpuInfo();
  const encUrl = gpu.available && gpu.shaderF16 ? MANGA_OCR_ENC_FP16 : MANGA_OCR_ENC_INT8;
  const [enc, dec, vocab] = await Promise.all([
    getSession(encUrl, 'Manga-OCR Encoder'),
    getSession(MANGA_OCR_DEC_INT8, 'Manga-OCR Decoder'),
    getVocab(),
  ]);

  const blocks: OcrLine[] = [];
  for (const b of boxes) {
    const text = await recognizeCrop(bmp, b, enc, dec, vocab);
    if (!text) continue;
    blocks.push({
      text,
      confidence: Math.round(b.score * 100),
      x0: b.x0,
      y0: b.y0,
      x1: b.x1,
      y1: b.y1,
    });
  }

  scheduleIdleUnload(req.idleUnloadMinutes ?? 5);
  return { width: bmp.width, height: bmp.height, blocks };
}

export async function preloadMangaOcrModels(
  detectorModel: WebGpuDetectorModel,
  onProgress?: (model: string, loaded: number, total: number, done: boolean) => void,
): Promise<void> {
  const detUrl = DETECTOR_URLS[detectorModel] ?? DETECTOR_URLS.int8;
  const gpu = await getWebGpuInfo();
  const encUrl = gpu.available && gpu.shaderF16 ? MANGA_OCR_ENC_FP16 : MANGA_OCR_ENC_INT8;
  const files: Array<[string, string]> = [
    [detUrl, `Bubble Detector (${detectorModel})`],
    [encUrl, 'Manga-OCR Encoder'],
    [MANGA_OCR_DEC_INT8, 'Manga-OCR Decoder'],
    [MANGA_OCR_VOCAB, 'Manga-OCR Vocab'],
  ];
  const emit = onProgress ?? reportProgress;
  for (const [url, label] of files) {
    const bytes = await fetchCachedBytes(url, (loaded, total) => emit(label, loaded, total, false));
    emit(label, bytes.byteLength, bytes.byteLength, true);
  }
}

export function runMangaOcrBitmap(bmp: ImageBitmap, req: Omit<OcrRequest, 'dataUrl'>): Promise<OcrResponse> {
  const p = chain.then(() => execBitmap(bmp, req));
  chain = p.catch(() => {});
  return p;
}

export function runMangaOcr(req: OcrRequest): Promise<OcrResponse> {
  const p = chain.then(async () => {
    const blob = await (await fetch(req.dataUrl)).blob();
    const bmp = await createImageBitmap(blob);
    try {
      return await execBitmap(bmp, req);
    } finally {
      bmp.close();
    }
  });
  chain = p.catch(() => {});
  return p;
}
