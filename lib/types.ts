export type SourceLang = 'auto' | 'ja' | 'en';
export type TargetLang = 'en' | 'vi';

export type LocalProfile = 'cpu' | 'webgpu';
export type OcrEngine = 'tesseract' | 'paddle' | 'manga-ocr';
export type TesseractPsm = '11' | '3' | '5' | '6';
export type LocalTranslator = 'bergamot' | 'wllama' | 'firefox-ml' | 'chrome-builtin' | 'llm' | 'none';
export type FirefoxMlModel = 'nllb' | 'opus-mt';
export type WllamaPreset = 'gemma4-e4b' | 'hy-mt3-1.8b' | 'bergamot' | 'custom';
export type WebGpuDetectorModel = 'int8' | 'v4-s-int8';

export interface GpuInfo {
  available: boolean;
  shaderF16: boolean;
  vendor?: string;
  architecture?: string;
  maxBufferSize?: number;
}

export interface WllamaTranslateRequest {
  texts: string[];
  from: string;
  to: string;
  preset: WllamaPreset;
  customGgufUrl: string;
  contextText: string;
  nGpuLayers: number;
  idleUnloadMinutes: number;
}

/** OpenAI-compatible endpoint (optional external LLM translator) */
export interface Endpoint {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxTokens: number;
  jsonMode: boolean;
  timeoutSec: number;
}

export type DictScope = 'ocr' | 'term' | 'output';

export interface DictEntry {
  id: string;
  enabled: boolean;
  scope: DictScope;
  from: string;
  to: string;
  regex: boolean;
  caseSensitive: boolean;
  site: string;
}

export interface OverlayStyle {
  fontFamily: string;
  minFontPx: number;
  maxFontPx: number;
  textColor: string;
  bgColor: string;
  bgOpacity: number;
  padding: number;
  uppercase: boolean;
}

export interface Settings {
  sourceLang: SourceLang;
  targetLang: TargetLang;

  local: {
    /** Execution profile: 'cpu' (bundled light WASM) or 'webgpu' (Manga-OCR + wllama GGUF) */
    profile: LocalProfile;
    ocrEngine: OcrEngine;
    tessPsm: TesseractPsm;
    detMaxSide: number;
    detThresh: number;
    boxThresh: number;
    unclipRatio: number;
    minConfidence: number;
    mergeGap: number;
    modelBaseUrl: string;
    translator: LocalTranslator;
    firefoxMlModel: FirefoxMlModel;
    llm: Endpoint;
    webgpu: {
      detectorModel: WebGpuDetectorModel;
      llmPreset: WllamaPreset;
      customGgufUrl: string;
      nGpuLayers: number;
      idleUnloadMinutes: number;
    };
  };

  /** Number of previous translated pages (same tab) given to the LLM as context */
  historyPages: number;
  dictionary: DictEntry[];
  /** Per-site context notes, keyed by hostname */
  siteContext: Record<string, string>;

  ui: {
    hoverButton: boolean;
    autoTranslate: boolean;
    minImageSize: number;
    showOriginalOnHover: boolean;
    overlay: OverlayStyle;
  };
}

/** Box is normalized to the image: x, y, w, h in 0..1 */
export type Box = [number, number, number, number];

export interface Region {
  box: Box;
  original: string;
  translated: string;
  confidence?: number;
}

export interface PageResult {
  regions: Region[];
  profile: LocalProfile;
  elapsedMs: number;
  crop?: Box;
  warnings?: string[];
}

export type ImageSource =
  | { kind: 'dataUrl'; dataUrl: string }
  | { kind: 'url'; url: string; pageUrl: string }
  | { kind: 'capture'; rect: { x: number; y: number; w: number; h: number }; dpr: number };

export interface OcrLine {
  text: string;
  confidence: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface OcrRequest {
  dataUrl: string;
  lang: SourceLang;
  engine?: OcrEngine;
  tessPsm?: TesseractPsm;
  detMaxSide: number;
  detThresh: number;
  boxThresh: number;
  unclipRatio: number;
  modelBaseUrl: string;
  detectOnly?: boolean;
  webgpuDetector?: WebGpuDetectorModel;
  idleUnloadMinutes?: number;
}

export interface OcrResponse {
  width: number;
  height: number;
  blocks: OcrLine[];
}
