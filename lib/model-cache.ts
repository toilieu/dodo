/** Simple IndexedDB cache for PaddleOCR ONNX models & character dictionaries. */

const DB_NAME = 'manga-translator-models';
const STORE = 'files';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getCached(key: string): Promise<ArrayBuffer | undefined> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => resolve(req.result as ArrayBuffer | undefined);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return undefined;
  }
}

async function putCached(key: string, data: ArrayBuffer): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(data, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (e) {
    console.warn('[MT] model cache write failed', e);
  }
}

export async function fetchCachedBytes(url: string): Promise<Uint8Array> {
  const isLocal = url.startsWith('chrome-extension://') || url.startsWith('moz-extension://');
  if (!isLocal) {
    const cached = await getCached(url);
    if (cached) return new Uint8Array(cached);
  }
  const res = await fetch(url, isLocal ? undefined : { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Failed to load model (${res.status}): ${url}`);
  const buf = await res.arrayBuffer();
  if (!isLocal) await putCached(url, buf);
  return new Uint8Array(buf);
}

export async function fetchCachedText(url: string): Promise<string> {
  const bytes = await fetchCachedBytes(url);
  return new TextDecoder('utf-8').decode(bytes);
}

export async function clearModelCache(): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
