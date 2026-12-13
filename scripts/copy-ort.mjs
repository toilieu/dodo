// Copies ONNX Runtime Web WASM assets into public/ort/ so they are bundled
// inside the extension (MV3 forbids loading remote code/WASM).
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const outDir = join(process.cwd(), 'public', 'ort');
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

// onnxruntime-web/webgpu (v1.31+) dynamically imports the asyncify WASM build
const files = [
  'ort-wasm-simd-threaded.asyncify.wasm',
  'ort-wasm-simd-threaded.asyncify.mjs',
];

for (const f of files) {
  const src = require.resolve(`onnxruntime-web/${f}`);
  if (!existsSync(src)) throw new Error(`ORT asset not found: ${src}`);
  cpSync(src, join(outDir, f));
}
console.log(`[copy-ort] copied ${files.length} files -> public/ort`);
