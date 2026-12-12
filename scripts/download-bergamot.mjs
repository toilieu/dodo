// Downloads Mozilla Bergamot WASM runtime, JS glue, and offline translation models
// (en->vi v2.0 and ja->en v2.1) into public/bergamot/ so translation runs 100% offline
// in both Chrome and Firefox without any remote API calls.
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const outDir = join(process.cwd(), 'public', 'bergamot');
const CDN = 'https://firefox-settings-attachments.cdn.mozilla.net/';

const ASSETS = [
  {
    file: 'bergamot-translator.js',
    url: 'https://raw.githubusercontent.com/mozilla-firefox/firefox/main/toolkit/components/translations/bergamot-translator/bergamot-translator.js',
  },
  {
    file: 'bergamot-translator.wasm',
    url: `${CDN}main-workspace/translations-wasm/05082c31-aee8-4249-9e01-c1865afd7520.wasm`,
  },
  // en -> vi (v2.0)
  {
    file: 'envi/model.envi.intgemm.alphas.bin',
    url: `${CDN}main-workspace/translations-models/20260522192834--e5c737d0-a39d-4bb8-8832-2bcc5ef45e5c--991fc4d6-87c3-476d-b879-ddeff0b6cae0.bin`,
  },
  {
    file: 'envi/lex.50.50.envi.s2t.bin',
    url: `${CDN}main-workspace/translations-models/20260522192836--32f34bd8-c481-4c26-aad9-eeddaac9cd79--cd40019d-37ce-4a14-8f11-ccddc804e7a2.bin`,
  },
  {
    file: 'envi/vocab.envi.spm',
    url: `${CDN}main-workspace/translations-models/20260522192839--8cf85580-732e-484a-8b75-7417bbef3c69--a5f5c4c0-3c8f-452d-ba95-68948247d1a4.spm`,
  },
  // ja -> en (v2.1, also used to pivot ja -> en -> vi)
  {
    file: 'jaen/model.jaen.intgemm.alphas.bin',
    url: `${CDN}main-workspace/translations-models/2b066368-11b5-4cee-92e8-e6156b334f80.bin`,
  },
  {
    file: 'jaen/lex.50.50.jaen.s2t.bin',
    url: `${CDN}main-workspace/translations-models/4e6b3270-8a2f-491d-b717-f99749328622.bin`,
  },
  {
    file: 'jaen/vocab.jaen.spm',
    url: `${CDN}main-workspace/translations-models/6f4898e3-ebaa-4a79-a1af-93a4f65b96fa.spm`,
  },
];

const force = process.argv.includes('--force');

let downloaded = 0;
let skipped = 0;

for (const { file, url } of ASSETS) {
  const dest = join(outDir, file);
  mkdirSync(dirname(dest), { recursive: true });
  if (!force && existsSync(dest) && statSync(dest).size > 0) {
    skipped++;
    continue;
  }
  console.log(`[download-bergamot] fetching ${file} ...`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Failed to download ${file} (${res.status}): ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error(`Empty response for ${file}: ${url}`);
  writeFileSync(dest, buf);
  downloaded++;
  console.log(`[download-bergamot] saved ${file} (${(buf.length / 1024 / 1024).toFixed(2)} MB)`);
}

console.log(`[download-bergamot] ready in public/bergamot (${downloaded} downloaded, ${skipped} cached)`);
