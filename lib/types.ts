export type Mode = 'local' | 'vlm';
export type SourceLang = 'auto' | 'ja' | 'en';
export type TargetLang = 'en' | 'vi';

export type OcrEngine = 'tesseract' | 'paddle';
export type TesseractPsm = '11' | '3' | '5' | '6';
export type LocalTranslator = 'firefox-ml' | 'libretranslate' | 'chrome-builtin' | 'llm' | 'google-free' | 'none';
export type FirefoxMlModel = 'nllb' | 'opus-mt';

export type BoxFormat = 'norm1000' | 'norm1' | 'pixel';
export type BoxOrder = 'xyxy' | 'yxyx';
export type VlmBoxSource = 'vlm' | 'paddle';

/** OpenAI-compatible endpoint (llama.cpp server, Ollama, LM Studio, OpenAI, OpenRouter, Gemini...) */
export interface Endpoint {
  baseUrl: string; // e.g. http://localhost:8080/v1
  apiKey: string;
  model: string;
  temperature: number;
  maxTokens: number;
  /** Send response_format: {type: "json_object"} (not every server supports it) */
  jsonMode: boolean;
  timeoutSec: number;
}

export type DictScope = 'ocr' | 'term' | 'output';

export interface DictEntry {
  id: string;
  enabled: boolean;
  /**
   * ocr    – fix OCR text before translating (from -> to, both in source language)
   * term   – glossary: `from` (source) is always translated as `to` (target)
   * output – post-process translated text (from -> to, both in target language)
   */
  scope: DictScope;
  from: string;
  to: string;
  regex: boolean;
  caseSensitive: boolean;
  /** Optional hostname restriction (empty = all sites) */
  site: string;
}

export interface OverlayStyle {
  fontFamily: string;
  minFontPx: number;
  maxFontPx: number;
  textColor: string;
  bgColor: string;
  bgOpacity: number; // 0..1
  padding: number;
  uppercase: boolean;
}

export interface Settings {
  mode: Mode;
  sourceLang: SourceLang;
  targetLang: TargetLang;

  local: {
    /** OCR backend: Tesseract 5 (WASM LSTM, bundled offline) or PaddleOCR (ONNX WASM) */
    ocrEngine: OcrEngine;
    /** Tesseract 5 page segmentation mode (11=sparse text, 3=auto, 5=vertical block, 6=uniform block) */
    tessPsm: TesseractPsm;
    /** Max image side sent to PaddleOCR DBNet detector (px, rounded to multiple of 32) */
    detMaxSide: number;
    /** DBNet pixel probability threshold (0..1) */
    detThresh: number;
    /** DBNet box mean score threshold (0..1) */
    boxThresh: number;
    /** DBNet box unclip expansion ratio (typically 1.5 - 2.0) */
    unclipRatio: number;
    /** Minimum recognition confidence (0..100) */
    minConfidence: number;
    /** Merge text boxes closer than this fraction of image width */
    mergeGap: number;
    /** Optional base URL hosting det.onnx, rec_ja.onnx, dict_ja.txt, rec_en.onnx, dict_en.txt */
    modelBaseUrl: string;
    translator: LocalTranslator;
    firefoxMlModel: FirefoxMlModel;
    libreUrl: string;
    libreApiKey: string;
    /** Use a small CPU LLM to polish the MT output using page context */
    llmRefine: boolean;
    llm: Endpoint;
  };

  vlm: {
    endpoint: Endpoint;
    systemPrompt: string;
    /** Free text appended to every request (series info, characters, tone...) */
    extraContext: string;
    boxSource: VlmBoxSource;
    boxFormat: BoxFormat;
    boxOrder: BoxOrder;
    maxImageDim: number;
    concurrency: number;
  };

  /** Number of previous translated pages (same tab) to give the LLM/VLM as context */
  historyPages: number;
  dictionary: DictEntry[];
  /** Per-site context notes, keyed by hostname */
  siteContext: Record<string, string>;

  ui: {
    hoverButton: boolean;
    autoTranslate: boolean;
    minImageSize: number; // px, both dimensions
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
  mode: Mode;
  elapsedMs: number;
  /** When only part of the image could be captured, the normalized sub-rect it covers */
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
  /** pixel coords in the OCR'd image */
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
  /** Skip recognition and only return detected boxes (used when VLM reads text) */
  detectOnly?: boolean;
}

export interface OcrResponse {
  width: number;
  height: number;
  /** paragraph-level blocks */
  blocks: OcrLine[];
}
