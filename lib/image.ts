/**
 * Image helpers that work in service workers, event pages and documents
 * (OffscreenCanvas + createImageBitmap).
 */

export async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  return (await fetch(dataUrl)).blob();
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < buf.length; i += CH) bin += String.fromCharCode(...buf.subarray(i, i + CH));
  return `data:${blob.type || 'image/png'};base64,${btoa(bin)}`;
}

export async function loadBitmap(src: Blob | string): Promise<ImageBitmap> {
  const blob = typeof src === 'string' ? await dataUrlToBlob(src) : src;
  return createImageBitmap(blob);
}

function canvas(w: number, h: number) {
  const c = new OffscreenCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  const ctx = c.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
  return { c, ctx };
}

/** Resize so that the longest side is <= maxDim (and optionally upscale to minWidth). */
export async function renderScaled(
  bmp: ImageBitmap,
  opts: { maxDim?: number; minWidth?: number; grayscale?: boolean; binarize?: boolean; type?: string; quality?: number },
): Promise<{ dataUrl: string; width: number; height: number; scale: number }> {
  let scale = 1;
  if (opts.minWidth && bmp.width < opts.minWidth) scale = Math.min(3, opts.minWidth / bmp.width);
  if (opts.maxDim) scale = Math.min(scale, opts.maxDim / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale);
  const h = Math.round(bmp.height * scale);
  const { c, ctx } = canvas(w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h);

  if (opts.grayscale || opts.binarize) {
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    const hist = new Uint32Array(256);
    for (let i = 0; i < d.length; i += 4) {
      const g = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
      d[i] = d[i + 1] = d[i + 2] = g;
      hist[g | 0]++;
    }
    if (opts.binarize) {
      const t = otsu(hist, w * h);
      for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = d[i] > t ? 255 : 0;
    }
    ctx.putImageData(img, 0, 0);
  }
  const blob = await c.convertToBlob({ type: opts.type ?? 'image/png', quality: opts.quality });
  return { dataUrl: await blobToDataUrl(blob), width: w, height: h, scale };
}

function otsu(hist: Uint32Array, total: number): number {
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0,
    wB = 0,
    max = 0,
    thr = 127;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > max) {
      max = between;
      thr = i;
    }
  }
  return thr;
}

/** Crop a screenshot (captureVisibleTab) to an element rect (CSS px * dpr). */
export async function cropDataUrl(
  dataUrl: string,
  rect: { x: number; y: number; w: number; h: number },
  dpr: number,
): Promise<Blob> {
  const bmp = await loadBitmap(dataUrl);
  const sx = Math.max(0, rect.x * dpr);
  const sy = Math.max(0, rect.y * dpr);
  const sw = Math.min(bmp.width - sx, rect.w * dpr);
  const sh = Math.min(bmp.height - sy, rect.h * dpr);
  const { c, ctx } = canvas(sw, sh);
  ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
  bmp.close();
  return c.convertToBlob({ type: 'image/png' });
}
