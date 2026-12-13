// Copies @wllama/wllama WebAssembly binary into public/wllama/ so it is bundled
// inside the extension (MV3 forbids loading remote WASM/code).
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const outDir = join(process.cwd(), 'public', 'wllama');
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const src = require.resolve('@wllama/wllama/esm/wasm/wllama.wasm');
if (!existsSync(src)) throw new Error(`wllama asset not found: ${src}`);
cpSync(src, join(outDir, 'wllama.wasm'));
console.log('[copy-wllama] copied wllama.wasm -> public/wllama');
