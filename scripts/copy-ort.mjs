// Copies ONNX Runtime Web WASM assets into public/ort/ so they are bundled
// inside the extension (MV3 forbids loading remote code/WASM).
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const outDir = join(process.cwd(), 'public', 'ort');
mkdirSync(outDir, { recursive: true });

const files = [
  'ort-wasm-simd-threaded.wasm',
  'ort-wasm-simd-threaded.mjs',
  'ort-wasm-simd-threaded.jsep.wasm',
  'ort-wasm-simd-threaded.jsep.mjs',
];

for (const f of files) {
  const src = require.resolve(`onnxruntime-web/${f}`);
  if (!existsSync(src)) throw new Error(`ORT asset not found: ${src}`);
  cpSync(src, join(outDir, f));
}
console.log(`[copy-ort] copied ${files.length} files -> public/ort`);
