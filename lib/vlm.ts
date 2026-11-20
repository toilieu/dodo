import { chat, type ChatMessage } from './openai';
import { parseLooseJson } from './json';
import { LANG_NAMES } from './settings';
import type { Box, Region, Settings } from './types';

function clamp01(v: number) {
  return Math.max(0, Math.min(1, v));
}

/** Convert a model-reported box into a normalized [x, y, w, h]. */
export function toNormBox(raw: any, s: Settings['vlm'], imgW: number, imgH: number): Box | null {
  let arr: number[] | null = null;
  if (Array.isArray(raw) && raw.length >= 4) arr = raw.slice(0, 4).map(Number);
  else if (raw && typeof raw === 'object') {
    const r = raw;
    if ('x1' in r) arr = [r.x1, r.y1, r.x2, r.y2].map(Number);
    else if ('xmin' in r) arr = [r.xmin, r.ymin, r.xmax, r.ymax].map(Number);
    else if ('x' in r && 'w' in r) arr = [r.x, r.y, r.x + r.w, r.y + r.h].map(Number);
  }
  if (!arr || arr.some((n) => !Number.isFinite(n))) return null;
  let [a, b, c, d] = arr;
  if (s.boxOrder === 'yxyx') [a, b, c, d] = [b, a, d, c];
  let div = [1, 1];
  if (s.boxFormat === 'norm1000') div = [1000, 1000];
  else if (s.boxFormat === 'pixel') div = [imgW, imgH];
  const x0 = clamp01(Math.min(a, c) / div[0]);
  const y0 = clamp01(Math.min(b, d) / div[1]);
  const x1 = clamp01(Math.max(a, c) / div[0]);
  const y1 = clamp01(Math.max(b, d) / div[1]);
  if (x1 - x0 < 0.003 || y1 - y0 < 0.003) return null;
  return [x0, y0, x1 - x0, y1 - y0];
}

function coordHelp(s: Settings['vlm'], w: number, h: number) {
  const order = s.boxOrder === 'yxyx' ? '[y_min, x_min, y_max, x_max]' : '[x_min, y_min, x_max, y_max]';
  const unit =
    s.boxFormat === 'norm1000'
      ? 'normalized to 0-1000 relative to image width/height'
      : s.boxFormat === 'norm1'
        ? 'normalized to 0.0-1.0 relative to image width/height'
        : `in pixels of the ${w}x${h} image`;
  return `"box": ${order}, ${unit}`;
}

export interface VlmInput {
  dataUrl: string;
  width: number;
  height: number;
  contextText: string;
  /** Pre-detected regions (PaddleOCR DBNet box source) */
  hints?: Region[];
}

export async function runVlm(s: Settings, input: VlmInput): Promise<Region[]> {
  const v = s.vlm;
  const target = LANG_NAMES[s.targetLang];
  const src = s.sourceLang === 'auto' ? 'Japanese or English' : LANG_NAMES[s.sourceLang];
  const system = v.systemPrompt.replaceAll('{TARGET}', target).replaceAll('{SOURCE}', src);

  let instr: string;
  if (input.hints?.length) {
    const list = input.hints
      .map((r, i) => {
        const b = r.box.map((n) => Math.round(n * 1000));
        return `${i + 1}. box(x,y,w,h per-mille)=[${b.join(',')}]${r.original ? ` OCR: ${r.original}` : ''}`;
      })
      .join('\n');
    instr = `Text regions were detected by a text detector. For every region, read the real text in the image at that location and translate from ${src} into ${target}.
${list}

Respond ONLY with JSON: {"regions": [{"id": 1, "text": "<original text>", "translation": "<${target} translation>"}]}. Use an empty translation for regions that contain no real text.`;
  } else {
    instr = `Source language: ${src}. Target language: ${target}.
Respond ONLY with JSON in this exact shape:
{"regions": [{${coordHelp(v, input.width, input.height)}, "text": "<original text>", "translation": "<${target} translation>"}]}
The box must tightly cover the text (the bubble interior). If there is no text, return {"regions": []}.`;
  }

  const userText = [input.contextText, instr].filter(Boolean).join('\n\n');
  const messages: ChatMessage[] = [
    { role: 'system', content: system },
    {
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: input.dataUrl } },
        { type: 'text', text: userText },
      ],
    },
  ];
  const out = await chat(v.endpoint, messages, { json: true });
  const parsed = parseLooseJson(out);
  const list: any[] = Array.isArray(parsed) ? parsed : parsed?.regions ?? parsed?.texts ?? parsed?.items ?? [];

  if (input.hints?.length) {
    const hints = input.hints;
    return hints.map((h, i) => {
      const m = list.find((x) => Number(x?.id) === i + 1) ?? list[i];
      return {
        ...h,
        original: String(m?.text ?? h.original),
        translated: String(m?.translation ?? m?.translated ?? ''),
      };
    }).filter((r) => r.translated.trim());
  }

  const regions: Region[] = [];
  for (const it of list) {
    const box = toNormBox(it?.box ?? it?.bbox ?? it?.box_2d ?? it?.bbox_2d, v, input.width, input.height);
    const translated = String(it?.translation ?? it?.translated ?? '').trim();
    if (!box || !translated) continue;
    regions.push({ box, original: String(it?.text ?? it?.original ?? ''), translated });
  }
  return regions;
}
