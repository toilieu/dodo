import type { Box, OcrLine, Region } from './types';

const JUNK = /^[\s\p{P}\p{S}0-9a-zA-Z]{0,2}$/u;

function isNoise(text: string, cjk: boolean): boolean {
  const t = text.trim();
  if (!t) return true;
  if (cjk) {
    // need at least one kana/kanji for Japanese
    if (!/[\u3040-\u30ff\u3400-\u9fff]/.test(t)) return true;
  } else {
    if (JUNK.test(t)) return true;
    const letters = (t.match(/[a-zA-Z]/g) ?? []).length;
    if (letters / t.length < 0.4) return true;
  }
  return false;
}

interface Group {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  parts: OcrLine[];
}

/**
 * Turn OCR text lines into speech-bubble-like regions:
 * filter noise / low-confidence, merge boxes that are very close together.
 */
export function groupOcr(
  lines: OcrLine[],
  imgW: number,
  imgH: number,
  opts: { minConfidence: number; mergeGap: number; cjk: boolean; skipNoiseFilter?: boolean },
): Region[] {
  const kept = opts.skipNoiseFilter
    ? lines
    : lines.filter((l) => l.confidence >= opts.minConfidence && !isNoise(l.text, opts.cjk));
  const gap = opts.mergeGap * imgW;
  const groups: Group[] = kept.map((l) => ({ x0: l.x0, y0: l.y0, x1: l.x1, y1: l.y1, parts: [l] }));

  const near = (a: Group, b: Group) =>
    a.x0 - gap <= b.x1 && b.x0 - gap <= a.x1 && a.y0 - gap <= b.y1 && b.y0 - gap <= a.y1;

  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        if (near(groups[i], groups[j])) {
          const a = groups[i],
            b = groups[j];
          groups[i] = {
            x0: Math.min(a.x0, b.x0),
            y0: Math.min(a.y0, b.y0),
            x1: Math.max(a.x1, b.x1),
            y1: Math.max(a.y1, b.y1),
            parts: [...a.parts, ...b.parts],
          };
          groups.splice(j, 1);
          merged = true;
          break outer;
        }
      }
    }
  }

  const regions = groups.map((g) => {
    // reading order inside a group: vertical JP = right->left, otherwise top->bottom
    const parts = [...g.parts].sort((a, b) => (opts.cjk ? b.x1 - a.x1 || a.y0 - b.y0 : a.y0 - b.y0 || a.x0 - b.x0));
    const text = parts.map((p) => p.text).join(opts.cjk ? '' : ' ');
    const conf = parts.reduce((s, p) => s + p.confidence, 0) / parts.length;
    const box: Box = [g.x0 / imgW, g.y0 / imgH, (g.x1 - g.x0) / imgW, (g.y1 - g.y0) / imgH];
    return { box, original: text, translated: '', confidence: conf } as Region;
  });

  // page reading order: top->bottom bands, right->left for manga
  return regions.sort((a, b) => {
    const band = Math.abs(a.box[1] - b.box[1]) < 0.05;
    if (band) return opts.cjk ? b.box[0] - a.box[0] : a.box[0] - b.box[0];
    return a.box[1] - b.box[1];
  });
}

/** Pad a normalized box a little so translated text has room. */
export function padBox(b: Box, px = 0.008): Box {
  const x = Math.max(0, b[0] - px);
  const y = Math.max(0, b[1] - px);
  return [x, y, Math.min(1 - x, b[2] + 2 * px), Math.min(1 - y, b[3] + 2 * px)];
}
