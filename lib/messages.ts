import type { ImageSource, OcrRequest, OcrResponse, PageResult } from './types';

/** content -> background */
export type BgRequest =
  | { type: 'process'; source: ImageSource; cacheKey?: string; host: string }
  | { type: 'clear-history' };

/** background -> offscreen (Chrome only) */
export interface OffscreenRequest {
  target: 'offscreen';
  type: 'ocr';
  req: OcrRequest;
}

/** background/popup -> content */
export type ContentRequest =
  | { type: 'builtin-translate'; texts: string[]; from: string; to: string }
  | { type: 'translate-image'; srcUrl?: string }
  | { type: 'translate-page' }
  | { type: 'toggle-overlay' }
  | { type: 'clear' }
  | { type: 'status' };

export type Resp<T> = { ok: true; data: T } | { ok: false; error: string; code?: string };

export type ProcessResp = Resp<PageResult>;
export type OcrResp = Resp<OcrResponse>;

export interface ContentStatus {
  images: number;
  translated: number;
  pending: number;
  visible: boolean;
}
