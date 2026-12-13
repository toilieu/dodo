import type { GpuInfo, ImageSource, OcrRequest, OcrResponse, PageResult, WllamaTranslateRequest } from './types';

export interface ModelDownloadProgress {
  model: string;
  loaded: number;
  total: number;
  done?: boolean;
}

export interface ModelProgressEvent {
  type: 'model-download-progress';
  progress: ModelDownloadProgress;
}

/** content / ui -> background */
export type BgRequest =
  | { type: 'process'; source: ImageSource; cacheKey?: string; host: string }
  | { type: 'clear-history' }
  | { type: 'gpu-info' }
  | { type: 'download-gpu-models' }
  | { type: 'clear-gpu-cache' }
  | { type: 'unload-gpu-models' };

/** background -> offscreen (Chrome only) */
export type OffscreenRequest =
  | { target: 'offscreen'; type: 'ocr'; req: OcrRequest }
  | { target: 'offscreen'; type: 'bergamot-translate'; texts: string[]; from: string; to: string }
  | { target: 'offscreen'; type: 'wllama-translate'; req: WllamaTranslateRequest }
  | { target: 'offscreen'; type: 'gpu-info' }
  | { target: 'offscreen'; type: 'download-gpu-models'; detectorModel: import('./types').WebGpuDetectorModel; preset: import('./types').WllamaPreset; customGgufUrl: string; nGpuLayers: number }
  | { target: 'offscreen'; type: 'clear-gpu-cache' }
  | { target: 'offscreen'; type: 'unload-gpu-models' };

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
export type TranslateResp = Resp<string[]>;
export type GpuInfoResp = Resp<GpuInfo>;

export interface ContentStatus {
  images: number;
  translated: number;
  pending: number;
  visible: boolean;
}
