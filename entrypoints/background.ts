import { browser } from 'wxt/browser';
import { getSettings } from '@/lib/settings';
import {
  acquire,
  clearAllGpuCaches,
  clearHistory,
  downloadAllGpuModels,
  PipelineError,
  processBitmap,
  queryGpuInfo,
  rememberPage,
  unloadAllGpuModels,
} from '@/lib/pipeline';
import type { BgRequest, ContentRequest, ProcessResp } from '@/lib/messages';
import type { PageResult } from '@/lib/types';

const cache = new Map<string, PageResult>();
let jobs = 0;
let keepAlive: ReturnType<typeof setInterval> | null = null;

/** Keep the Chrome service worker alive during long OCR / GPU translation requests. */
function jobStart() {
  jobs++;
  keepAlive ??= setInterval(() => browser.runtime.getPlatformInfo().catch(() => {}), 20_000);
}
function jobEnd() {
  jobs--;
  if (jobs <= 0 && keepAlive) {
    clearInterval(keepAlive);
    keepAlive = null;
  }
}

function sendToTab(tabId: number, msg: ContentRequest, frameId?: number) {
  return browser.tabs.sendMessage(tabId, msg, frameId !== undefined ? { frameId } : undefined);
}

async function handleProcess(req: Extract<BgRequest, { type: 'process' }>, sender: any): Promise<ProcessResp> {
  const settings = await getSettings();
  const tabId: number = sender.tab?.id ?? -1;
  const key = req.cacheKey
    ? `${req.cacheKey}|${settings.local.profile}|${settings.local.ocrEngine}|${settings.local.translator}|${settings.local.webgpu.llmPreset}|${settings.local.webgpu.detectorModel}|${settings.sourceLang}|${settings.targetLang}|${JSON.stringify(settings.dictionary).length}`
    : '';
  if (key && cache.has(key)) return { ok: true, data: cache.get(key)! };

  jobStart();
  try {
    const bmp = await acquire(req.source, sender.tab?.windowId);
    try {
      const result = await processBitmap(bmp, {
        settings,
        host: req.host,
        tabId,
        builtin: async (texts, from, to) => {
          const r: any = await sendToTab(tabId, { type: 'builtin-translate', texts, from, to }, sender.frameId);
          if (!r?.ok) throw new Error(r?.error ?? 'Built-in translator failed');
          return r.data;
        },
      });
      rememberPage(tabId, result.regions);
      if (key) {
        cache.set(key, result);
        if (cache.size > 300) cache.delete(cache.keys().next().value!);
      }
      return { ok: true, data: result };
    } finally {
      bmp.close();
    }
  } catch (e: any) {
    console.warn('[MT] process failed', e);
    return { ok: false, error: String(e?.message ?? e), code: e instanceof PipelineError ? e.code : undefined };
  } finally {
    jobEnd();
  }
}

export default defineBackground(() => {
  browser.runtime.onInstalled.addListener(() => {
    browser.contextMenus.removeAll().then(() => {
      browser.contextMenus.create({ id: 'mt-image', title: 'Translate this image', contexts: ['image'] });
      browser.contextMenus.create({ id: 'mt-page', title: 'Translate all images on this page', contexts: ['page'] });
      browser.contextMenus.create({ id: 'mt-toggle', title: 'Show / hide translations', contexts: ['page', 'image'] });
    });
  });

  browser.contextMenus.onClicked.addListener((info, tab) => {
    if (!tab?.id) return;
    const msg: ContentRequest =
      info.menuItemId === 'mt-image'
        ? { type: 'translate-image', srcUrl: info.srcUrl }
        : info.menuItemId === 'mt-page'
          ? { type: 'translate-page' }
          : { type: 'toggle-overlay' };
    sendToTab(tab.id, msg, info.menuItemId === 'mt-image' ? info.frameId : undefined).catch(() => {});
  });

  browser.commands?.onCommand.addListener(async (cmd) => {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return;
    if (cmd === 'translate-page') sendToTab(tab.id, { type: 'translate-page' }).catch(() => {});
    if (cmd === 'toggle-overlay') sendToTab(tab.id, { type: 'toggle-overlay' }).catch(() => {});
  });

  browser.tabs.onRemoved.addListener((tabId) => clearHistory(tabId));

  browser.runtime.onMessage.addListener((msg: any, sender, sendResponse) => {
    if (msg?.target === 'offscreen') return; // handled by the offscreen document
    const req = msg as BgRequest;
    if (req?.type === 'process') {
      handleProcess(req, sender).then(sendResponse);
      return true;
    }
    if (req?.type === 'clear-history') {
      if (sender.tab?.id) clearHistory(sender.tab.id);
      cache.clear();
      sendResponse({ ok: true, data: null });
      return undefined;
    }
    if (req?.type === 'gpu-info') {
      queryGpuInfo()
        .then((data) => sendResponse({ ok: true, data }))
        .catch((e) => sendResponse({ ok: false, error: String(e?.message ?? e) }));
      return true;
    }
    if (req?.type === 'download-gpu-models') {
      jobStart();
      getSettings()
        .then((s) => downloadAllGpuModels(s))
        .then(() => sendResponse({ ok: true, data: null }))
        .catch((e) => sendResponse({ ok: false, error: String(e?.message ?? e) }))
        .finally(() => jobEnd());
      return true;
    }
    if (req?.type === 'clear-gpu-cache') {
      clearAllGpuCaches()
        .then(() => {
          cache.clear();
          sendResponse({ ok: true, data: null });
        })
        .catch((e) => sendResponse({ ok: false, error: String(e?.message ?? e) }));
      return true;
    }
    if (req?.type === 'unload-gpu-models') {
      unloadAllGpuModels()
        .then(() => sendResponse({ ok: true, data: null }))
        .catch((e) => sendResponse({ ok: false, error: String(e?.message ?? e) }));
      return true;
    }
    return undefined;
  });
});
