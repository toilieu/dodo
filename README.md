# Manga Translator (Chrome + Firefox MV3 Extension)

Offline-first in-page manga / comic OCR and translation extension (`ja` / `en` → `vi` / `en`):

1. Detects manga images on any webpage
2. Runs OCR (horizontal English or vertical Japanese with furigana handling)
3. Translates into **Vietnamese** or **English** directly inside the browser — no cloud credits or local server required
4. Renders translated text cleanly over each speech bubble

Built with [WXT](https://wxt.dev) (Manifest V3), TypeScript, ONNX Runtime Web (WebGPU/WASM), Mozilla Bergamot WASM, and [`@wllama/wllama`](https://github.com/ngxson/wllama) v4.

---

## Two Local Profiles

| | **CPU (Light)** — default | **WebGPU (Quality)** — recommended iGPU ≥ AMD Radeon 780M |
|---|---|---|
| **Setup** | Bundled offline inside the extension (works immediately) | Models download once on-demand and cache in IndexedDB / OPFS |
| **Detection & OCR** | PaddleOCR (`det.onnx` + `rec_en.onnx` / `rec_ja.onnx`) or Tesseract 5 (WASM) | **Bubble Detector** (`comic-text-and-bubble-detector`) + **Manga-OCR ONNX** (vertical Japanese, ignores furigana) · PaddleOCR WebGPU for English |
| **Translation** | **Mozilla Bergamot WASM** (~0.2s/page, 100% offline) · optional Chrome Translator, Firefox ML, or OpenAI-compatible LLM | **`@wllama/wllama` v4 (WebGPU GGUF)**:<br>• **Hy-MT3 1.8B** *(default, 1.35 GB, ~30 tok/s)*<br>• **Gemma 4 E4B QAT** *(4.21 GB, ~15 tok/s, highest JA/EN → VI quality)*<br>• **Bergamot** *(instant)* or **Custom GGUF URL** |
| **Memory** | Minimal RAM | Auto-unloads GPU models after configurable idle timeout (default 5 min) |

---

## Quick Start

```bash
npm install          # copies ORT/wllama WASM and downloads bundled CPU models & Bergamot
npm run dev          # Chrome with hot reload (auto-enables Vulkan WebGPU flags on Linux)
npm run dev:firefox  # Firefox with hot reload (enables dom.webgpu.enabled)

npm run typecheck    # TypeScript check
npm run build:all    # -> .output/chrome-mv3 and .output/firefox-mv3
npm run zip          # -> .output/*-chrome.zip
npm run zip:firefox  # -> .output/*-firefox.zip and *-sources.zip
```

### Load manually
- **Chrome / Chromium**: open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `.output/chrome-mv3`.
  *(On Linux, launch Chrome with `--enable-unsafe-webgpu --enable-features=Vulkan --use-angle=vulkan` if WebGPU is not enabled by default.)*
- **Firefox**: open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and select `.output/firefox-mv3/manifest.json`.
  If the popup shows *"Host access is not granted"*, click **Grant access**.

### Usage
- Click the toolbar icon to switch between **CPU (Light)** and **WebGPU (Quality)**, select languages, and click **Translate page** (`Alt+Shift+T`).
- Hover any manga image → click **文→A**, or right-click → *Translate this image*.
- Press `Alt+Shift+H` to toggle overlays; click any translated bubble to peek at the original artwork.
- Enable **Auto-translate** in the popup to translate pages automatically as you scroll.

---

## WebGPU Mode Setup

1. Open **Settings → Engine** and confirm the WebGPU badge shows `WebGPU ✓`.
2. Pick a **Translator preset**:
   - **Hy-MT3 1.8B (Fast)** *(default)* — 1.35 GB, dedicated translation model (~2.4–4.5s/page on Radeon 780M).
   - **Gemma 4 E4B (Best quality)** — 4.21 GB, best natural Vietnamese & Japanese nuance (~4.2–7.0s/page on Radeon 780M), supports glossary and multi-page context.
   - **Bergamot (Instant)** — uses bundled offline Bergamot (~0.2s/page) while keeping WebGPU Manga-OCR for vertical Japanese.
   - **Custom GGUF** — load any compatible `.gguf` URL via `wllama`.
3. Click **Download models** to pre-download and cache the detector, Manga-OCR, and selected GGUF model (or let them download automatically on first translation).
4. Use **Unload GPU models** to free VRAM immediately, or **Clear cached models** to reclaim browser storage.

---

## Dictionary & Text Normalization

In **Settings → Dictionary** (supports JSON and CSV `from,to,scope,site` import/export):
- `ocr`: fix OCR text before translating (source → source)
- `term`: glossary entries always translated as configured (placeholders for MT, glossary prompt for LLMs)
- `output`: post-process translated text (target → target)

Built-in normalization (`lib/text-normalize.ts`) automatically strips border/speedline junk, skips standalone SFX/keep-words (`Hmm`, `Yeah`, `OK`...), and neutralizes stiff Vietnamese MT pronouns (`Tôi xin lỗi` → `Xin lỗi`, `bạn` → `cậu` when used as a pronoun).

---

## Architecture

```
content script ──(img element)──► background ──► acquire image
  │  overlay (shadow DOM)               │   1. canvas (same-origin / blob / data)
  │  hover button, auto mode            │   2. extension fetch (+Referer via DNR rule)
  │  Chrome Translator API              │   3. captureVisibleTab + crop (fallback)
  │                                     ▼
  │   CPU (Light):     PaddleOCR / Tesseract ─► group ─► normalize ─► Bergamot WASM
  │   WebGPU (Quality): Bubble Detector + Manga-OCR (JA) / Paddle (EN) ─► wllama GGUF
  ◄────────── regions (normalized boxes + text) ───────────┘
```

- **Chrome MV3**: WebGPU / WASM workloads (`onnxruntime-web`, `bergamot`, `wllama`) run inside an **offscreen document** (`entrypoints/offscreen/main.ts`).
- **Firefox MV3**: runs directly inside the background event page (with native `WebAssembly.mozIntGemm` acceleration in Bergamot).

```
entrypoints/
  background.ts        message router, context menus, shortcuts, page cache
  content/             image discovery, overlay rendering, hover button, auto mode
  offscreen/           Chrome-only WebGPU/WASM host (OCR, Bergamot, wllama)
  popup/  options/     UI
lib/
  pipeline.ts          image acquisition, CPU/WebGPU routing, context & history
  ocr-engine.ts        PaddleOCR ONNX Runtime Web (DBNet det + CTC rec)
  manga-ocr-engine.ts  WebGPU Bubble Detector (RT-DETR v2) + Manga-OCR ONNX
  tesseract-engine.ts  Tesseract 5 WASM fallback
  bergamot-engine.ts   Offline Mozilla Bergamot WASM translator
  wllama-engine.ts     @wllama/wllama v4 WebGPU GGUF translator
  ocr-grouping.ts      line-to-bubble grouping, noise filtering, reading order
  text-normalize.ts    OCR cleanup, keep-words/SFX skip, Vietnamese pronoun rules
  translate.ts         translator router (Bergamot, wllama, Chrome/Firefox ML, LLM)
  dictionary.ts        ocr/term/output rules, glossary protection
  model-cache.ts       IndexedDB cache & storage usage helpers
  settings.ts types.ts messages.ts image.ts json.ts openai.ts
```

## Releases & CI
- **CI** (`.github/workflows/ci.yml`): runs `typecheck` and builds separate artifacts per browser (`manga-translator-chrome`, `manga-translator-firefox`, `manga-translator-firefox-sources`).
- **Release** (`.github/workflows/release.yml`): pushing a tag `vX.Y.Z` builds and attaches tagged packages per browser (`manga-translator-vX.Y.Z-chrome.zip`, `manga-translator-vX.Y.Z-firefox.zip`, `manga-translator-vX.Y.Z-firefox-sources.zip`, `SHA256SUMS.txt`). Browser-specific tags (`vX.Y.Z-chrome`, `vX.Y.Z-firefox`) build only that target browser.

## Known Limitations
- Only `<img>` elements are detected (canvas-rendered or CSS background manga pages are not yet supported).
- The screenshot capture fallback works in the top frame only, on the visible viewport area.
