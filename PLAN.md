# PLAN.md — Kế hoạch nâng cấp Local WebGPU Mode (Mode 2)

> Tài liệu chốt kiến trúc, kết quả benchmark thực tế trên **AMD Radeon 780M (RDNA 3, Chrome WebGPU, `shader-f16: true`, `crossOriginIsolated=false`)**, và lộ trình triển khai cho `projectdodo`.

---

## 1. Kiến trúc 2 chế độ Local

| Thành phần | Mode 1: `CPU / Light` (giữ nguyên) | Mode 2: `WebGPU / Quality` (iGPU ≥ AMD 780M) |
| :--- | :--- | :--- |
| **Đối tượng** | Máy không có WebGPU / cần cài là dùng ngay | Máy có iGPU/dGPU WebGPU (khuyến nghị Chromium; Firefox fallback an toàn khi thiếu WebGPU) |
| **Phân phối model** | Bundle sẵn trong extension | **Tải on-demand** lần đầu, cache trong OPFS / CacheStorage (không làm phình file `.zip`) |
| **1. Detect Bubble/Text** | `det.onnx` (PP-OCRv4 DBNet) + `lib/ocr-grouping.ts` | `ogkalu/comic-text-and-bubble-detector` (`detector_int8.onnx` 44 MB hoặc `detector-v4-s_int8.onnx` 11 MB) — phân tách `bubble`, `text_bubble`, `text_free` |
| **2. OCR** | `rec_en.onnx` (EN) | **EN:** `rec_en.onnx` (WebGPU)<br>**JA:** `onnx-community/manga-ocr-base-ONNX` (`encoder_model_fp16.onnx` + `decoder_model_int8.onnx` + `vocab.txt`) — đọc chữ dọc `tategaki` & bỏ furigana |
| **3. Dịch thuật** | **Mozilla Bergamot WASM** (~0.2s/trang) | **`@wllama/wllama@4.0.0` (WebGPU GGUF)** với 3 preset:<br>• **Quality:** `Gemma-4-E4B-it-QAT` (`UD-Q4_K_XL`, 4.21 GB)<br>• **Light:** `Hy-MT3-1.8B` (`Q4_K_M`, 1.35 GB)<br>• **Instant:** `Bergamot WASM` (~0.2s/trang) |

---

## 2. Kết quả Benchmark thực tế (AMD Radeon 780M, Chrome WebGPU)

Dữ liệu test: `test/samples/shangri-la-frontier/chap-287/ja/{02,03}.jpg` (đối chiếu ground truth `vi/{02,03}.jpg`) và `test/samples/hakanagi-kasumi/chap-016/en/02.jpg`.

### 2.1. Detection + Japanese Vertical OCR (`onnxruntime-web@1.31.1` WebGPU)
- **Models:** `ogkalu/comic-text-and-bubble-detector` (`detector_int8.onnx`) + `onnx-community/manga-ocr-base-ONNX` (`encoder_model_fp16.onnx` + `decoder_model_int8.onnx`).
- **Kết quả:** Cả 3 model chạy 100% trên WebGPU; load từ cache cực nhanh (`det`: 2.5s, `enc`: 0.38s, `dec`: 0.11s).
- **Độ chính xác chữ dọc + bỏ furigana:** **~95–98%** (so với 0% trước đây của PaddleOCR).
- **Tốc độ hiện tại (chưa có KV-cache):** `det ~3.1–3.4s/trang`, `ocr ~8.8–12.5s/trang` (có thể tối ưu xuống ~2–3s/trang khi dùng `detector-v4-s_int8.onnx` 11 MB + KV-cache).
- **Lưu ý kỹ thuật:**
  - `decoder_model_fp16.onnx` trong repo `onnx-community/manga-ocr-base-ONNX` bị lỗi type mismatch khi convert → **dùng `decoder_model_int8.onnx` (29.6 MB)**.
  - Dùng `vocab.txt` từ `kha-white/manga-ocr-base` thay vì `AutoTokenizer` để bỏ hẳn phụ thuộc `transformers.js` ở khâu OCR.

### 2.2. Local WebGPU LLM Translation (`wllama@4.0.0` vs `onnxruntime-web`)

| Model | Engine | Dung lượng | Tốc độ (tok/s) | TG / trang | EN→VI | JA→VI | Kết luận |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **`Gemma-4-E4B-it-QAT`** (`unsloth/...UD-Q4_K_XL.gguf`) | `wllama` v4 | 4.21 GB | **13.6 – 15.6** | **4.2 – 7.0s** | **10/10** | **10/10** | **Chốt Preset Quality.** Duy nhất dịch đúng 100% cả câu hiragana khó & giữ tốt context/xưng hô. |
| **`Hy-MT3-1.8B`** (`tencent/...Q4_K_M.gguf`) | `wllama` v4 | **1.35 GB** | **28.3 – 31.6** | **2.4 – 4.5s** | **10/10** | **8.5/10** | **Chốt Preset Light.** Nhanh, giữ tốt format số thứ tự, hỗ trợ glossary/context, chỉ lệch nhẹ vài câu hiragana. |
| `HY-MT1.5-1.8B` (`tencent/...Q4_K_M.gguf`) | `wllama` v4 | 1.13 GB | 30.7 – 34.3 | 2.5 – 4.1s | 10/10 | 8.5/10 | Tương đương Hy-MT3 nhưng hay rớt số thứ tự & dính katakana. |
| `TranslateGemma-4B-it` (`mradermacher/...Q4_K_M.gguf`) | `wllama` v4 | 2.49 GB | 15.3 – 15.8 | 4.3 – 6.5s | 9.5/10 | 8.5/10 | Sạch, load cache 2.2s, nhưng template cứng (không nhận custom prompt glossary/xưng hô). |
| `Qwen3.5-4B` (`unsloth/...Q4_K_M.gguf`) | `wllama` v4 | 2.74 GB | 12.8 – 15.0 | 4.6 – 7.7s | 9.5/10 | 8/10 | Hết bleed tiếng Trung nhưng vẫn kém `Gemma-4-E4B-QAT` ở câu hiragana. |
| `GemmaX2-28-2B-v0.1` (`mradermacher/...Q4_K_M.gguf`) | `wllama` v4 | 1.71 GB | 15.4 – 18.7 | 3.0 – 5.2s | 9/10 | 8/10 | Chậm bằng 1/2 `Hy-MT3-1.8B`, dạng completion đơn câu. |
| `LFM3-1.7B` (`LiquidAI/...Q4_K_M.gguf`) | `wllama` v4 | 1.10 GB | 28.1 – 33.6 | 2.0 – 3.5s | Khá | Yếu | Nhanh, không bleed tiếng Trung, nhưng 1.7B đa năng vẫn sai nghĩa JA→VI nhiều. |
| `Qwen3.5-2B` (`unsloth/...Q4_K_M.gguf`) | `wllama` v4 | 1.28 GB | 22.5 – 27.2 | 2.1 – 4.0s | Khá | Yếu | Nhanh gấp ~10x bản ONNX, nhưng 2B bị bleed sang tiếng Trung. |
| `Qwen3.5-2B-ONNX` (`onnx-community`, `q4f16`) | `ort-web` | 1.58 GB | 1.9 – 2.6 | 29 – 38s | Tốt | Yếu | Rất chậm trên ONNX WebGPU do linear attention chưa fuse. |
| `MiniCPM5-2B-ONNX` (`RASMUS`, `q4f16`) | `ort-web` | 1.83 GB | 27.0 – 30.5 | 4.2 – 6.3s | Kém | Rất kém | Nhanh nhưng tiếng Việt rất yếu. |
| `Ling-3.0-tiny` (`bartowski/...Q3_K_M.gguf`) | `wllama` v4 | 3.78 GB | 18.9 – 22.1 | 3.2 – 6.2s | TB | Rất kém | Nặng, trang 3 copy lại tiếng Nhật không dịch. |
| `Aion-1.0-Instruct-2.3B` (`AtomicChat/...Q4_K_M.gguf`) | `wllama` v4 | 1.57 GB | — | — | — | — | Lỗi `unknown model architecture: 'aion'` trên `wllama@4.0.0`. |

---

## 3. Lộ trình triển khai

### Phase 1 — Tách Local Profile + Tích hợp Japanese Manga-OCR (P0)
- **Settings & Types (`lib/types.ts`, `lib/settings.ts`):**
  - Thêm `local.profile: 'cpu' | 'webgpu'` (mặc định `'cpu'` để giữ trải nghiệm cài là chạy ngay).
  - Thêm `local.webgpu`: cấu hình `detectorModel`, `jaOcrModel`, `llmPreset: 'gemma4-e4b' | 'hy-mt3-1.8b' | 'bergamot' | 'custom'`, `customGgufUrl`, `idleUnloadMinutes`.
  - Feature-detect `navigator.gpu.requestAdapter()` và `adapter.features.has('shader-f16')` để hiển thị trạng thái GPU trong Options/Popup và tự fallback an toàn về `'cpu'` (đặc biệt trên Firefox Linux chưa bật WebGPU).
- **OCR Engine (`lib/manga-ocr-engine.ts` + tích hợp vào `lib/ocr-engine.ts` / `lib/pipeline.ts`):**
  - Triển khai `ogkalu/comic-text-and-bubble-detector` (`detector_int8.onnx` / `detector-v4-s_int8.onnx`) với `onnxruntime-web/webgpu` (tự fallback WASM nếu cần).
  - Triển khai `Manga-OCR` (`encoder_model_fp16.onnx` + `decoder_model_int8.onnx` + `vocab.txt`), lưu cache qua `lib/model-cache.ts`, kích hoạt cho `sourceLang === 'ja'` (và dùng chung hoặc giữ `rec_en.onnx` cho `en`).
  - Xác minh trên `test/samples/shangri-la-frontier/chap-287/ja/`.

### Phase 2 — Tích hợp `@wllama/wllama@4.0.0` (WebGPU Local LLM)
- **Dependency & Assets:**
  - Cài `@wllama/wllama` (`^4.0.0`), copy `wllama.wasm` vào `public/wllama/` (tương tự `scripts/copy-ort.mjs`).
- **Engine (`lib/wllama-engine.ts`):**
  - Chạy trong Chrome offscreen document (`entrypoints/offscreen/main.ts`) hoặc Firefox background event page (`entrypoints/background.ts`).
  - Hỗ trợ 2 chế độ prompt:
    - **`gemma4-e4b` (Chat + Context + Glossary):** tái sử dụng prompt xưng hô tiếng Việt, `dictionary.ts`, `historyPages`, tắt thinking (`enable_thinking: false`).
    - **`hy-mt3-1.8b` (Official HY-MT prompt):** dùng đúng template của Tencent (`Translate the following segment into Vietnamese...`, có hỗ trợ terminology/context).
  - Thêm **idle unload timer** (mặc định 3–5 phút không dịch → gọi `wllama.exit()` và `.release()` session OCR để trả lại 1.5–4.5 GB RAM/VRAM cho hệ thống).
- **Translator wiring (`lib/translate.ts`, `lib/pipeline.ts`):**
  - Thêm translator `'wllama'` bên cạnh `'bergamot'`, `'llm'`, `'firefox-ml'`, `'chrome-builtin'`.

### Phase 3 — UI Quản lý Model & Trải nghiệm người dùng
- **Options / Popup (`entrypoints/options/`, `entrypoints/popup/`):**
  - Chọn nhanh `CPU / Light` vs `WebGPU / Quality`, hiển thị thông tin GPU (adapter, `shader-f16`).
  - Chọn preset dịch (`Gemma-4-E4B-QAT 4.2 GB`, `Hy-MT3-1.8B 1.35 GB`, `Bergamot`, hoặc nhập URL `.gguf` tùy chọn).
  - Thanh tiến trình tải model lần đầu (`progressCallback`), hiển thị dung lượng OPFS/CacheStorage đang dùng và nút **Xóa cache model** (tránh lỗi `QuotaExceededError` khi đổi qua lại nhiều model lớn).

### Phase 4 — Tối ưu hóa & Mở rộng (Sau khi Phase 1–3 ổn định)
- Tối ưu tốc độ Manga-OCR bằng `detector-v4-s_int8.onnx` (11 MB) và thêm KV-cache cho decoder.
- Thử nghiệm chế độ **inpainting nhẹ** (MI-GAN / LaMa ONNX) hoặc lấy màu nền biên bubble theo mask cho chữ ngoài speech bubble.
- Thử nghiệm truyền thêm ngữ cảnh hình ảnh (multimodal) vào `Gemma-4-E4B-QAT` nếu muốn nâng cấp nhận diện người nói để chia xưng hô tiếng Việt chính xác hơn.
