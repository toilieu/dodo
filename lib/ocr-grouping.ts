import type { Box, OcrLine, Region, SourceLang } from './types';

const JUNK = /^[\s\p{P}\p{S}0-9a-zA-Z]{0,2}$/u;
const CJK_RE = /[\u3040-\u30ff\u3400-\u9fff]/;
const PUNCT_ONLY = /^[\s\p{P}\p{S}…！？!?]+$/u;

function isCjk(t: string): boolean {
  return CJK_RE.test(t);
}

function isLatin(t: string): boolean {
  if (JUNK.test(t)) return false;
  const letters = (t.match(/[a-zA-Z]/g) ?? []).length;
  return letters / t.length >= 0.4;
}

function isNoise(text: string, lang: SourceLang): boolean {
  const t = text.trim();
  if (!t) return true;
  if (lang === 'ja') return !isCjk(t);
  if (lang === 'en') return !isLatin(t);
  return !isCjk(t) && !isLatin(t);
}

interface Group {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  charSize: number;
  parts: OcrLine[];
}

/**
 * Turn OCR text lines into speech-bubble-like regions:
 * filter noise / low-confidence, merge lines belonging to the same bubble,
 * and expand boxes to cover adjacent punctuation / low-confidence fragments.
 */
export function groupOcr(
  lines: OcrLine[],
  imgW: number,
  imgH: number,
  opts: { minConfidence: number; mergeGap: number; lang: SourceLang; skipNoiseFilter?: boolean },
): Region[] {
  const kept: OcrLine[] = [];
  const dropped: OcrLine[] = [];
  for (const l of lines) {
    if (opts.skipNoiseFilter || (l.confidence >= opts.minConfidence && !isNoise(l.text, opts.lang))) {
      kept.push(l);
    } else {
      dropped.push(l);
    }
  }

  const baseGap = opts.mergeGap * imgW;
  const maxChar = imgW * 0.06;
  const groups: Group[] = kept.map((l) => ({
    x0: l.x0,
    y0: l.y0,
    x1: l.x1,
    y1: l.y1,
    charSize: Math.min(maxChar, Math.min(l.x1 - l.x0, l.y1 - l.y0)),
    parts: [l],
  }));

  const near = (a: Group, b: Group) => {
    const gapX = Math.max(0, Math.max(a.x0 - b.x1, b.x0 - a.x1));
    const gapY = Math.max(0, Math.max(a.y0 - b.y1, b.y0 - a.y1));
    const overlapX = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
    const overlapY = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
    const minW = Math.max(1, Math.min(a.x1 - a.x0, b.x1 - b.x0));
    const hA = a.y1 - a.y0;
    const hB = b.y1 - b.y0;
    const minH = Math.max(1, Math.min(hA, hB));
    const maxH = Math.max(hA, hB);
    const minCs = Math.max(1, Math.min(a.charSize, b.charSize));
    const maxCs = Math.max(a.charSize, b.charSize);
    const cs = maxCs;

    const isCjkPair =
      opts.lang === 'ja' ||
      (opts.lang === 'auto' && (a.parts.some((p) => isCjk(p.text)) || b.parts.some((p) => isCjk(p.text))));

    if (isCjkPair) {
      if (gapX <= baseGap && gapY <= baseGap) return true;
      // Vertical CJK columns side-by-side inside the same bubble
      if (gapY <= Math.max(baseGap, cs * 0.6) && gapX <= Math.max(baseGap, cs * 1.6)) return true;
      // Horizontal CJK lines stacked vertically
      if (overlapX >= minW * 0.2 && gapY <= Math.max(baseGap, cs * 1.4)) return true;
      return false;
    }

    // Horizontal (Latin/English) text:
    // Reject merging wildly different font sizes (e.g. giant SFX next to normal speech bubble).
    if (maxCs > minCs * 1.8) return false;

    // 1. Words on the same single horizontal line (same baseline, single-row boxes only).
    //    Restricting to single-row boxes (maxH <= minCs * 1.6) prevents merging two
    //    adjacent multi-line speech bubbles (e.g. side-by-side double/peanut bubbles).
    if (
      maxH <= minCs * 1.6 &&
      maxH <= minH * 1.5 &&
      overlapY >= minH * 0.6 &&
      gapX <= Math.min(baseGap * 0.65, minCs * 0.55)
    ) {
      return true;
    }

    // 2. Lines stacked vertically inside the same bubble:
    //    MUST overlap horizontally (prevents merging side-by-side speech bubbles),
    //    and vertical gap is scaled by minCs so large boxes don't reach across panels.
    if (overlapX >= minW * 0.25 && gapY <= Math.max(baseGap * 0.85, minCs * 1.35)) {
      return true;
    }

    return false;
  };

  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        if (near(groups[i], groups[j])) {
          const a = groups[i],
            b = groups[j];
          const parts = [...a.parts, ...b.parts];
          const charSize = Math.min(
            maxChar,
            parts.reduce((s, p) => s + Math.min(p.x1 - p.x0, p.y1 - p.y0), 0) / parts.length,
          );
          groups[i] = {
            x0: Math.min(a.x0, b.x0),
            y0: Math.min(a.y0, b.y0),
            x1: Math.max(a.x1, b.x1),
            y1: Math.max(a.y1, b.y1),
            charSize,
            parts,
          };
          groups.splice(j, 1);
          merged = true;
          break outer;
        }
      }
    }
  }

  // Expand bubble boxes to cover adjacent small dropped fragments (punctuation, furigana, low-conf lines)
  for (const d of dropped) {
    const dw = d.x1 - d.x0;
    const dh = d.y1 - d.y0;
    if (dw > imgW * 0.35 || dh > imgH * 0.35) continue;
    const t = d.text.trim();
    if (d.confidence < 15 && !PUNCT_ONLY.test(t)) continue;
    for (const g of groups) {
      const gap = Math.max(baseGap, g.charSize * 0.8);
      if (g.x0 - gap <= d.x1 && d.x0 - gap <= g.x1 && g.y0 - gap <= d.y1 && d.y0 - gap <= g.y1) {
        g.x0 = Math.min(g.x0, d.x0);
        g.y0 = Math.min(g.y0, d.y0);
        g.x1 = Math.max(g.x1, d.x1);
        g.y1 = Math.max(g.y1, d.y1);
        break;
      }
    }
  }

  const regions = groups.map((g) => {
    const groupCjk = opts.lang === 'ja' || (opts.lang === 'auto' && g.parts.some((p) => isCjk(p.text)));
    const vertical =
      groupCjk &&
      g.parts.reduce((s, p) => s + (p.y1 - p.y0), 0) > g.parts.reduce((s, p) => s + (p.x1 - p.x0), 0);
    // reading order inside a group: vertical JP = right->left, otherwise top->bottom
    const parts = [...g.parts].sort((a, b) => (vertical ? b.x1 - a.x1 || a.y0 - b.y0 : a.y0 - b.y0 || a.x0 - b.x0));
    const text = parts.map((p) => p.text).join(groupCjk ? '' : ' ');
    const conf = parts.reduce((s, p) => s + p.confidence, 0) / parts.length;
    const box: Box = [g.x0 / imgW, g.y0 / imgH, (g.x1 - g.x0) / imgW, (g.y1 - g.y0) / imgH];
    return { box, original: text, translated: '', confidence: conf } as Region;
  });

  const pageCjk = opts.lang === 'ja' || (opts.lang === 'auto' && regions.some((r) => isCjk(r.original)));
  // page reading order: top->bottom bands, right->left for manga
  return regions.sort((a, b) => {
    const band = Math.abs(a.box[1] - b.box[1]) < 0.05;
    if (band) return pageCjk ? b.box[0] - a.box[0] : a.box[0] - b.box[0];
    return a.box[1] - b.box[1];
  });
}

/**
 * Pad a normalized box symmetrically in pixel space so the overlay
 * completely covers original glyphs, outlines, punctuation and rounded corners.
 */
export function padBox(b: Box, imgW = 1000, imgH = 1000): Box {
  const minPadPx = Math.max(6, imgW * 0.012);
  const maxPadPx = Math.max(14, imgW * 0.035);
  const padXPx = Math.min(maxPadPx, Math.max(minPadPx, b[2] * imgW * 0.08));
  const padYPx = Math.min(maxPadPx, Math.max(minPadPx, b[3] * imgH * 0.12));
  const px = padXPx / imgW;
  const py = padYPx / imgH;
  const x = Math.max(0, b[0] - px);
  const y = Math.max(0, b[1] - py);
  return [x, y, Math.min(1 - x, b[2] + 2 * px), Math.min(1 - y, b[3] + 2 * py)];
}
