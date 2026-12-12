// Downloads PaddleOCR ONNX models & character dictionaries into public/models/
// so they are bundled directly inside the extension (100% offline, no CDN needed at runtime).
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const outDir = join(process.cwd(), 'public', 'models');
mkdirSync(outDir, { recursive: true });

const MODELS = [
  {
    file: 'det.onnx',
    url: 'https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_det_infer.onnx',
  },
  {
    file: 'rec_en.onnx',
    url: 'https://huggingface.co/monkt/paddleocr-onnx/resolve/main/languages/english/rec.onnx',
  },
  {
    file: 'dict_en.txt',
    url: 'https://huggingface.co/monkt/paddleocr-onnx/resolve/main/languages/english/dict.txt',
  },
  {
    file: 'rec_ja.onnx',
    url: 'https://huggingface.co/breezedeus/cnocr-ppocr-japan_PP-OCRv3/resolve/main/japan_PP-OCRv3_rec_infer.onnx',
  },
  {
    file: 'dict_ja.txt',
    url: 'https://cdn.jsdelivr.net/gh/PaddlePaddle/PaddleOCR@release/2.7/ppocr/utils/dict/japan_dict.txt',
  },
];

const force = process.argv.includes('--force');

let downloaded = 0;
let skipped = 0;

for (const { file, url } of MODELS) {
  const dest = join(outDir, file);
  if (!force && existsSync(dest) && statSync(dest).size > 0) {
    skipped++;
    continue;
  }
  console.log(`[download-models] fetching ${file} ...`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Failed to download ${file} (${res.status}): ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error(`Empty response for ${file}: ${url}`);
  writeFileSync(dest, buf);
  downloaded++;
  console.log(`[download-models] saved ${file} (${(buf.length / 1024 / 1024).toFixed(2)} MB)`);
}

console.log(`[download-models] ready in public/models (${downloaded} downloaded, ${skipped} cached)`);
