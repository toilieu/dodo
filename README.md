# Manga Translator (Chrome + Firefox extension)

Translate manga / comic images directly on any website:

1. Finds the manga images on the page
2. Reads the text with OCR (Japanese, vertical or horizontal, or English)
3. Translates it into **English** or **Vietnamese**
4. Draws the translation over each speech bubble

There are two modes:

| | **Local** | **VLM** |
|---|---|---|
| OCR | PaddleOCR (PP-OCRv4 det + PP-OCRv3/v5 mobile rec via ONNX Runtime WASM on CPU) | The vision model reads the image itself (or PaddleOCR DBNet finds the boxes and the VLM reads them) |
| Translation | LibreTranslate/Argos (self-hosted), Chrome's built-in Translator, a small CPU LLM, or Google (online) | The same VLM call |
| Context | Dictionary + optional small LLM "polish" pass that uses page context | Custom system prompt + extra context + per-site notes + glossary + previous pages |
| Server | none (or LibreTranslate / llama.cpp on CPU) | Any OpenAI-compatible `/v1/chat/completions`: llama.cpp, Ollama, LM Studio, OpenAI, OpenRouter, Gemini… |

Built with [WXT](https://wxt.dev) (Manifest V3) and TypeScript. There is no UI framework.

---

## Quick start

```bash
npm install          # also copies the ONNX Runtime Web WASM assets into public/ort
npm run dev          # Chrome with hot reload
npm run dev:firefox  # Firefox with hot reload

npm run build:all    # -> .output/chrome-mv3  and  .output/firefox-mv3
npm run zip && npm run zip:firefox
```

**Load it by hand**
- Chrome: open `chrome://extensions`, turn on Developer mode, click *Load unpacked* and pick `.output/chrome-mv3`.
- Firefox: open `about:debugging#/runtime/this-firefox`, click *Load Temporary Add-on* and pick `.output/firefox-mv3/manifest.json`.
  If the popup says *"Host access is not granted"*, click **Grant access**. Firefox MV3 may not grant `<all_urls>` at install.

**Use it**
- Popup → **Translate page**, or press `Alt+Shift+T`
- Hover an image → click **文→A**
- Right-click an image → *Translate this image*
- `Alt+Shift+H` shows or hides the overlay. Click a bubble to see the original art under it.
- Turn on **Auto-translate** to translate images as you scroll.

---

## Local mode setup

OCR runs on CPU inside the extension using **PaddleOCR** via ONNX Runtime Web (WASM SIMD). The first time a language is used, the mobile ONNX models are downloaded and cached in IndexedDB:
- Detection: `ch_PP-OCRv4_det_infer.onnx` (~4.7 MB)
- Japanese recognition: `japan_PP-OCRv3_rec_infer.onnx` (~10.1 MB) + `japan_dict.txt`
- English recognition: `en_PP-OCRv5_mobile_rec` (`rec.onnx`, ~7.8 MB) + `dict.txt`

To stay fully offline, serve a folder containing `det.onnx`, `rec_ja.onnx`, `dict_ja.txt`, `rec_en.onnx`, `dict_en.txt` and put its URL in **Settings → Local → Custom models base URL**.

Pick a translator:

**Firefox built-in ML (default on Firefox, on-device, Firefox 134+)**
Uses Firefox's `browser.trial.ml` runtime with quantized Opus-MT models (`Xenova/opus-mt-ja-en`, `Xenova/opus-mt-en-vi`; `ja → vi` pivots through English). Click **Grant AI permission** in the popup or settings. On Firefox Beta/Release, you may need to enable `browser.ml.enable` and `extensions.ml.enabled` in `about:config`.

**LibreTranslate (fully local, default on Chrome)**
```bash
docker run -ti --rm -p 5000:5000 libretranslate/libretranslate --load-only ja,en,vi
```

**Chrome built-in Translator.** On-device, Chrome 138+, no server needed (Chrome only).

**Small CPU LLM**, as the translator or as a "polish" pass over the machine translation:
```bash
# llama.cpp
llama-server -hf Qwen/Qwen2.5-1.5B-Instruct-GGUF:Q4_K_M --port 8080 -c 4096
# or Ollama
ollama run qwen2.5:1.5b      # base URL: http://localhost:11434/v1
```
Other good tiny models: `gemma-3-1b-it`, `qwen3-1.7b`, `llama-3.2-1b-instruct`.

### Dictionary
In **Settings → Dictionary** (you can import and export JSON or CSV `from,to,scope,site`):
- `ocr`: fixes common OCR mistakes before translating (source → source)
- `term`: glossary. Names and terms always come out as you set them. Machine translators get placeholders; LLMs and VLMs get the list in the prompt. If a whole bubble matches a term, translation is skipped.
- `output`: rewrites the translated text, e.g. remove `-san`, or force pronoun style in Vietnamese (`tôi` → `tớ`)

Each entry can be a regex and can be limited to one site.

---

## VLM mode setup

You need any OpenAI-compatible endpoint that accepts image input.

| Server | Base URL | Notes |
|---|---|---|
| llama.cpp | `http://localhost:8080/v1` | `llama-server -hf ggml-org/Qwen2.5-VL-7B-Instruct-GGUF` (or `-m model.gguf --mmproj mmproj.gguf`) |
| Ollama | `http://localhost:11434/v1` | `ollama run qwen2.5vl:7b`. You **must** allow extension origins: `OLLAMA_ORIGINS="chrome-extension://*,moz-extension://*" ollama serve` |
| LM Studio | `http://localhost:1234/v1` | Turn on the local server |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini`, `gpt-4.1-mini`… |
| OpenRouter | `https://openrouter.ai/api/v1` | `qwen/qwen2.5-vl-72b-instruct`… |
| Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.5-flash`. Set box order to **y,x,y,x** |

**Bounding boxes.** Each model reports coordinates in its own way. Set **Box coordinate format** to match:
- Qwen3-VL, Gemini, GLM-4.xV: normalized `0–1000`
- Qwen2.5-VL: pixels

If your model's boxes are unreliable, set **Text boxes come from → PaddleOCR**. PaddleOCR's DBNet detector then finds the boxes (skipping the recognition model), and the VLM only reads and translates the numbered regions.

**Context.** The request includes:
- the system prompt (editable; `{TARGET}` and `{SOURCE}` are filled in)
- *Extra context*
- the per-site notes from the popup
- the glossary from the dictionary
- the last *N* translated pages from the same tab, for continuity

---

## How it works

```
content script ──(img element)──► background ──► acquire image
  │  overlay (shadow DOM)               │   1. canvas (same-origin / blob / data)
  │  hover button, auto mode            │   2. extension fetch (+Referer via DNR session rule)
  │  Chrome Translator API              │   3. captureVisibleTab + crop (last resort)
  │                                     ▼
  │                         Local: PaddleOCR (ONNX WASM) ─► group ─► dictionary ─► MT ─► (LLM polish)
  │                         VLM:   (PaddleOCR DBNet boxes?) ─► chat/completions with image ─► JSON
  ◄────────── regions (normalized boxes + text) ───────────┘
```

- **Chrome**: PaddleOCR (ONNX Runtime WebAssembly) runs in an **offscreen document**.
- **Firefox**: PaddleOCR runs directly in the background event page.

```
entrypoints/
  background.ts        message router, context menus, commands, cache
  content/             overlay rendering, image detection, hover button, auto mode
  offscreen/           Chrome-only PaddleOCR/ONNX host
  popup/  options/     UI
lib/
  pipeline.ts          image acquisition + local / VLM pipelines + context/history
  ocr-engine.ts        PaddleOCR ONNX Runtime Web (DBNet det + CTC rec)
  model-cache.ts       IndexedDB cache for ONNX models & char dicts
  ocr-grouping.ts      lines → bubble regions, noise filtering, reading order
  translate.ts         LibreTranslate, Google, LLM translate/refine
  vlm.ts               VLM prompt + box parsing
  dictionary.ts        ocr/term/output rules, glossary protection
  openai.ts            minimal OpenAI-compatible client
  settings.ts types.ts json.ts image.ts messages.ts
```

## Known limitations
- PaddleOCR's Japanese recognizer is weaker on vertical furigana and heavily stylized manga fonts than a VLM. VLM mode, or VLM with PaddleOCR DBNet boxes, is much more accurate.
- Images drawn on `<canvas>` or used as CSS backgrounds are not detected yet. Only `<img>` is.
- The screenshot fallback works in the top frame only, and only on the visible part of the image.
