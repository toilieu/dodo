/**
 * Offline Neural Machine Translation powered by Mozilla's Bergamot (Marian NMT WASM).
 * Works 100% offline in both Chrome (offscreen document) and Firefox (background page,
 * automatically using WebAssembly.mozIntGemm when available).
 */
import { browser } from 'wxt/browser';

interface BergamotPairAssets {
  model: string;
  lex: string;
  vocab: string;
}

const PAIR_ASSETS: Record<string, BergamotPairAssets> = {
  'en>vi': {
    model: '/bergamot/envi/model.envi.intgemm.alphas.bin',
    lex: '/bergamot/envi/lex.50.50.envi.s2t.bin',
    vocab: '/bergamot/envi/vocab.envi.spm',
  },
  'ja>en': {
    model: '/bergamot/jaen/model.jaen.intgemm.alphas.bin',
    lex: '/bergamot/jaen/lex.50.50.jaen.s2t.bin',
    vocab: '/bergamot/jaen/vocab.jaen.spm',
  },
};

const MODEL_CONFIG = [
  'beam-size: 1',
  'normalize: 1.0',
  'word-penalty: 0',
  'max-length-break: 256',
  'mini-batch-words: 1024',
  'workspace: 128',
  'max-length-factor: 3.0',
  'skip-cost: true',
  'cpu-threads: 0',
  'quiet: true',
  'quiet-translation: true',
  'gemm-precision: int8shiftAlphaAll',
  'alignment: soft',
].join('\n');

let modPromise: Promise<any> | null = null;
let service: any = null;
const loadedModels = new Map<string, any>();
let chain: Promise<unknown> = Promise.resolve();

function loadGlueScript(url: string): Promise<void> {
  if (typeof (globalThis as any).loadBergamot === 'function') return Promise.resolve();
  if (typeof document !== 'undefined') {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = url;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error(`Failed to load Bergamot glue script: ${url}`));
      document.head.appendChild(s);
    });
  }
  if (typeof (globalThis as any).importScripts === 'function') {
    (globalThis as any).importScripts(url);
    return Promise.resolve();
  }
  return Promise.reject(new Error('No script loader available for Bergamot WASM'));
}

async function fetchBytes(relPath: string): Promise<Uint8Array> {
  const url = browser.runtime.getURL(relPath as any);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to load Bergamot asset ${relPath} (HTTP ${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

async function getModule(): Promise<any> {
  if (modPromise) return modPromise;
  modPromise = (async () => {
    const glueUrl = browser.runtime.getURL('/bergamot/bergamot-translator.js' as any);
    const [, wasmBinary] = await Promise.all([
      loadGlueScript(glueUrl),
      fetchBytes('/bergamot/bergamot-translator.wasm'),
    ]);
    const factory = (globalThis as any).loadBergamot;
    if (typeof factory !== 'function') {
      throw new Error('loadBergamot factory not found after loading bergamot-translator.js');
    }
    const mod = await new Promise<any>((resolve) => {
      const m = factory({
        wasmBinary,
        print: () => {},
        printErr: (s: string) => console.debug('[MT][Bergamot]', s),
        onRuntimeInitialized() {
          resolve(m);
        },
      });
    });
    service = new mod.BlockingService({ cacheSize: 0 });
    return mod;
  })().catch((e) => {
    modPromise = null;
    throw e;
  });
  return modPromise;
}

function toAligned(mod: any, bytes: Uint8Array, alignment: number) {
  const mem = new mod.AlignedMemory(bytes.byteLength, alignment);
  mem.getByteArrayView().set(bytes);
  return mem;
}

async function getModel(from: string, to: string): Promise<{ mod: any; model: any }> {
  const key = `${from}>${to}`;
  const assets = PAIR_ASSETS[key];
  if (!assets) {
    throw new Error(`Offline Bergamot model not bundled for ${from} -> ${to}`);
  }
  const mod = await getModule();
  let model = loadedModels.get(key);
  if (!model) {
    const [modelBytes, lexBytes, vocabBytes] = await Promise.all([
      fetchBytes(assets.model),
      fetchBytes(assets.lex),
      fetchBytes(assets.vocab),
    ]);
    const modelMem = toAligned(mod, modelBytes, 256);
    const lexMem = toAligned(mod, lexBytes, 64);
    const vocabMem = toAligned(mod, vocabBytes, 64);
    const vocabs = new mod.AlignedMemoryList();
    vocabs.push_back(vocabMem);
    model = new mod.TranslationModel(from, to, MODEL_CONFIG, modelMem, lexMem, vocabs, null);
    loadedModels.set(key, model);
    console.debug(`[MT] Bergamot model loaded offline: ${key}`);
  }
  return { mod, model };
}

async function translatePair(texts: string[], from: string, to: string): Promise<string[]> {
  if (!texts.length) return [];
  const { mod, model } = await getModel(from, to);
  const vec = new mod.VectorString();
  const opts = new mod.VectorResponseOptions();
  try {
    for (const t of texts) {
      vec.push_back(t);
      opts.push_back({ qualityScores: false, alignment: false, html: false });
    }
    const res = service.translate(model, vec, opts);
    try {
      const out: string[] = [];
      const n = res.size();
      for (let i = 0; i < n; i++) {
        out.push(String(res.get(i).getTranslatedText() ?? '').replace(/\uFFFD/g, '').trim());
      }
      return out;
    } finally {
      res.delete();
    }
  } finally {
    vec.delete();
    opts.delete();
  }
}

async function executeBergamot(texts: string[], from: string, to: string): Promise<string[]> {
  if (!texts.length || from === to) return texts;
  const key = `${from}>${to}`;
  if (PAIR_ASSETS[key]) {
    return translatePair(texts, from, to);
  }
  // Pivot ja -> en -> vi offline using the two bundled Mozilla models
  if (from === 'ja' && to === 'vi') {
    const en = await translatePair(texts, 'ja', 'en');
    return translatePair(en, 'en', 'vi');
  }
  throw new Error(`Offline Bergamot does not support ${from} -> ${to}`);
}

/** Serialized offline Bergamot translation (safe for concurrent page requests). */
export function runBergamot(texts: string[], from: string, to: string): Promise<string[]> {
  const job = chain.then(() => executeBergamot(texts, from, to));
  chain = job.catch(() => {});
  return job;
}
