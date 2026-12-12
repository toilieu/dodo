// Copies Tesseract.js v5 worker & WASM core assets and downloads Tesseract 5
// traineddata (eng, jpn, jpn_vert) into public/tesseract/ so OCR works 100%
// offline inside the extension with zero CDN fetches or CSP issues.
import { cpSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const outDir = join(process.cwd(), 'public', 'tesseract');
const langDir = join(outDir, 'lang-data');
mkdirSync(langDir, { recursive: true });

// 1. Copy worker & LSTM-only WASM core bundles from node_modules
const workerSrc = require.resolve('tesseract.js/dist/worker.min.js');
cpSync(workerSrc, join(outDir, 'worker.min.js'));

const coreFiles = ['tesseract-core-simd-lstm.wasm.js', 'tesseract-core-lstm.wasm.js'];
for (const f of coreFiles) {
  const src = require.resolve(`tesseract.js-core/${f}`);
  if (!existsSync(src)) throw new Error(`Tesseract core asset not found: ${src}`);
  cpSync(src, join(outDir, f));
}
console.log(`[setup-tesseract] copied worker + ${coreFiles.length} core files -> public/tesseract`);

// 2. Download Tesseract 5 LSTM traineddata (4.0.0_best_int)
const LANGS = ['eng', 'jpn', 'jpn_vert'];
const force = process.argv.includes('--force');

let downloaded = 0;
let skipped = 0;

for (const lang of LANGS) {
  const file = `${lang}.traineddata.gz`;
  const dest = join(langDir, file);
  if (!force && existsSync(dest) && statSync(dest).size > 0) {
    skipped++;
    continue;
  }
  const url = `https://cdn.jsdelivr.net/npm/@tesseract.js-data/${lang}/4.0.0_best_int/${file}`;
  console.log(`[setup-tesseract] fetching ${file} ...`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Failed to download ${file} (${res.status}): ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error(`Empty response for ${file}: ${url}`);
  writeFileSync(dest, buf);
  downloaded++;
  console.log(`[setup-tesseract] saved ${file} (${(buf.length / 1024 / 1024).toFixed(2)} MB)`);
}

console.log(`[setup-tesseract] lang-data ready (${downloaded} downloaded, ${skipped} cached)`);
