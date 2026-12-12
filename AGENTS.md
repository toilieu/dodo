# AGENTS.md — Manga Translator (`projectdodo`)

## 1. Project Overview
Cross-browser MV3 extension (Chrome & Firefox) built with **WXT 0.20**, **TypeScript 5.7**, and **Vite 8** for offline-first in-page manga OCR and translation (`en`/`ja` → `vi`/`en`), with optional OpenAI-compatible LLM/VLM support.

## 2. Architecture

### Runtime Topology
- **Chrome MV3**:
  - `entrypoints/background.ts` (service worker) orchestrates `lib/pipeline.ts`.
  - `entrypoints/offscreen/main.ts` (offscreen document) hosts WebGPU/WASM workloads: **PaddleOCR** (`lib/ocr-engine.ts`), **Tesseract 5** (`lib/tesseract-engine.ts`), and **Mozilla Bergamot** (`lib/bergamot-engine.ts`).
- **Firefox MV3**:
  - Background event page runs OCR and Bergamot directly in-process (automatically using `WebAssembly.mozIntGemm` in Bergamot when available; `offscreen` entrypoint is skipped on Firefox).
- **Content Script** (`entrypoints/content/index.ts`, `entrypoints/content/overlay.ts`):
  - Discovers manga images, sends requests to background, renders translated text boxes over bubbles, and hosts Chrome's optional built-in Translator API bridge.

### Local Translation Pipeline (`lib/pipeline.ts`)
1. **Image Acquisition**: Fetch with `declarativeNetRequest` Referer spoofing, dataUrl, or visible tab capture.
2. **OCR (`lib/ocr-engine.ts` — default `'paddle'`)**:
   - Offline **PaddleOCR** (`det.onnx` PP-OCRv4 + `rec_en.onnx` / `rec_ja.onnx`) via `onnxruntime-web/webgpu`.
   - Prefers `executionProviders: ['webgpu', 'wasm']` when `navigator.gpu.requestAdapter()` succeeds; falls back automatically to single-threaded WASM SIMD (`['wasm']`).
   - Optional fallback: **Tesseract 5** (`lib/tesseract-engine.ts`, bundled offline in `public/tesseract/`).
3. **Bubble Grouping (`lib/ocr-grouping.ts`)**:
   - Filters low-confidence/non-script lines and merges lines into speech-bubble regions.
   - For horizontal Latin/EN text, vertical stacking requires horizontal overlap (`overlapX >= 20%`) to prevent merging adjacent side-by-side speech bubbles; same-row merging is bounded by word spacing.
4. **Normalization, Noise Removal & Keep-Words (`lib/text-normalize.ts`)**:
   - `normalizeOcrText()`: Unicode `NFKC`, strips border/speedline junk, fixes EN line-break hyphenation while preserving JP honorifics (`-senpai`, `-kun`, `-chan`, `-san`, `-sensei`, etc.), fixes uppercase OCR confusions (`|` → `I`, `0` → `O`, `1` → `I`, `5` → `S`), cleans CJK stray spaces and prolonged sound marks.
   - `isGarbageOcr()`: drops pure punctuation/numbers, high-junk-ratio strings, isolated meaningless fragments, and isolated small kana.
   - `shouldSkipStandalone()`: skips translation and **hides the overlay box** when a bubble stands alone as a keep-word/SFX/interjection from `lib/data/keep-words-en.json` or `lib/data/keep-words-ja.json` (handles edge punctuation, character elongation like `yeeeah`/`okaaay`, and short multi-word combinations up to 3 tokens).
5. **Glossary Protection (`lib/dictionary.ts`)**:
   - Merges user dictionary entries (priority) with `builtinTransliterationTerms()` from `lib/data/keep-words-ja.json` (`keep_transliteration`).
6. **Offline Translation (`lib/bergamot-engine.ts` — default `'bergamot'`)**:
   - Powered by **Mozilla Bergamot** (Marian NMT WASM v3.0) running 100% offline on both Chrome and Firefox.
   - Bundled models in `public/bergamot/`: `en → vi` (v2.0, ~36.9 MB) and `ja → en` (v2.1, ~54.7 MB; `ja → vi` pivots `ja → en → vi` offline).
   - Other supported translators in `lib/translate.ts`: `firefox-ml`, `libretranslate`, `chrome-builtin`, `llm`, `none`. (`google-free` was removed and auto-migrates to `bergamot` in `lib/settings.ts`.)
7. **Vietnamese Pronoun Neutralization (`lib/text-normalize.ts`)**:
   - `normalizeVietnamesePronouns()` omits redundant leading subject pronouns in short expressions (`Tôi xin lỗi` → `Xin lỗi`, `Bạn ổn không?` → `Ổn không?`) and softens stiff MT pronouns (`bạn` → `cậu`, `quý vị` → `mọi người`) while preserving `"bạn"` when used as a noun (`là bạn`, `trở thành bạn`, `người bạn`, `bạn bè`).
   - LLM (`lib/translate.ts`) and VLM (`lib/settings.ts`) prompts also instruct neutral Vietnamese pronouns when speaker hierarchy is unclear.

## 3. Key Directories & Offline Assets (Gitignored)
All large runtime binaries, models, and copyrighted test images are excluded via `.gitignore`:
- `public/ort/` — ONNX Runtime Web WASM + WebGPU JSEP files (`node scripts/copy-ort.mjs`).
- `public/models/` — PaddleOCR ONNX models & dicts (`node scripts/download-models.mjs`).
- `public/bergamot/` — Mozilla Bergamot WASM, JS glue, `envi` & `jaen` models (`node scripts/download-bergamot.mjs`).
- `public/tesseract/` — Tesseract 5 worker, WASM core, `eng`/`jpn`/`jpn_vert` traineddata (`node scripts/setup-tesseract.mjs`).
- `test/samples/` — Local copyrighted manga benchmark dataset (165 images across 2 series, 5 chapters, indexed by `test/samples/manifest.json`):
  - `hakanagi-kasumi/chap-016/{en,vi}` (`en → vi`, 19 vs 17 pages), `chap-031/en` (21 pages)
  - `shangri-la-frontier/chap-{287,288,289}/{ja,vi}` (`ja → vi`, 18/18 1:1 aligned per chapter)

## 4. Current State & Known Issues

### Working Well
- **EN → VI offline pipeline** (PaddleOCR + grouping + `text-normalize` + Bergamot WASM):
  - Verified on `hakanagi-kasumi/chap-016/en` (`02.jpg`–`06.jpg`): ~99% line detection/recognition, clean bubble separation, ~113–266 ms/page offline translation, standalone keep-words (`Hmm`, `Yeah`, `OK`, `Cute`) skipped without rendering boxes.
- **Builds**: `npm run typecheck` and `npm run build:all` pass cleanly for both `.output/chrome-mv3/` and `.output/firefox-mv3/`.

### Known Limitations / Next Priorities
1. **Japanese vertical OCR is currently broken in local mode (P0)**:
   - PaddleOCR DBNet detects vertical JP columns accurately, but `lib/ocr-engine.ts` rotates vertical crops `-90°`, turning upright Kanji/Kana sideways, which `rec_ja.onnx` (trained on upright horizontal text) cannot read (0% usable). Furigana also contaminates standard OCR engines (both PaddleOCR and Tesseract).
   - **Planned fix**: Replace Japanese recognition with **Manga-OCR (ONNX)** (purpose-built for vertical manga text + furigana ignoring).
2. **Corner scanlator watermarks (P2)**:
   - Low-contrast top-left watermarks on some EN scans (e.g., `ANGE RON` / `ROMLANGE ID`) can still pass confidence thresholds and render a box.
3. **Speaker-aware Vietnamese pronouns (Future)**:
   - Pure OCR + MT cannot determine speaker identity, gender, or social hierarchy from images; requires VLM mode or a future Speaker Identification / Character Re-ID stage.

## 5. Useful Commands
```bash
npm run typecheck          # tsc --noEmit
npm run build              # Build Chrome MV3 (.output/chrome-mv3)
npm run build:firefox      # Build Firefox MV3 (.output/firefox-mv3)
npm run build:all          # Build both Chrome and Firefox
npm run download-models    # Fetch PaddleOCR ONNX models into public/models/
npm run download-bergamot  # Fetch Mozilla Bergamot WASM + envi/jaen models into public/bergamot/
```
