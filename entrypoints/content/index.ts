import { browser } from 'wxt/browser';
import { getSettings, onSettingsChanged, DEFAULT_SETTINGS } from '@/lib/settings';
import type { ContentRequest, ContentStatus, ProcessResp } from '@/lib/messages';
import type { Box, ImageSource, PageResult, Settings } from '@/lib/types';
import { fitText, overlayCss } from './overlay';

type Status = 'queued' | 'pending' | 'done' | 'error';

interface ImgState {
  img: HTMLImageElement;
  src: string;
  status: Status;
  result?: PageResult;
  error?: string;
  layer: HTMLDivElement;
  lastSize: string;
}

export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,
  runAt: 'document_idle',
  main() {
    let settings: Settings = DEFAULT_SETTINGS;
    const states = new Map<HTMLImageElement, ImgState>();
    const isTop = window === window.top;
    let visible = true;

    // ------------------------------------------------------------ shadow root
    const host = document.createElement('manga-translator-root');
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    const root = document.createElement('div');
    root.className = 'root';
    const hoverBtn = document.createElement('button');
    hoverBtn.className = 'hover-btn';
    hoverBtn.textContent = '文→A';
    hoverBtn.title = 'Translate this image';
    shadow.append(style, root, hoverBtn);
    const mount = () => {
      if (!host.isConnected) document.documentElement.appendChild(host);
    };
    mount();

    const applyStyle = () => (style.textContent = overlayCss(settings.ui.overlay));
    applyStyle();

    // ------------------------------------------------------------ helpers
    const srcOf = (img: HTMLImageElement) => img.currentSrc || img.src;

    function contentRect(img: HTMLImageElement): DOMRect {
      const r = img.getBoundingClientRect();
      const cs = getComputedStyle(img);
      const bl = parseFloat(cs.borderLeftWidth) || 0;
      const bt = parseFloat(cs.borderTopWidth) || 0;
      const br = parseFloat(cs.borderRightWidth) || 0;
      const bb = parseFloat(cs.borderBottomWidth) || 0;
      const pl = parseFloat(cs.paddingLeft) || 0;
      const pt = parseFloat(cs.paddingTop) || 0;
      const pr = parseFloat(cs.paddingRight) || 0;
      const pb = parseFloat(cs.paddingBottom) || 0;
      const cx = r.left + bl + pl;
      const cy = r.top + bt + pt;
      const cw = Math.max(0, r.width - bl - br - pl - pr);
      const ch = Math.max(0, r.height - bt - bb - pt - pb);
      const fit = cs.objectFit;
      if ((fit === 'contain' || fit === 'scale-down' || fit === 'none') && img.naturalWidth && img.naturalHeight) {
        const s =
          fit === 'none'
            ? 1
            : fit === 'scale-down'
              ? Math.min(1, cw / img.naturalWidth, ch / img.naturalHeight)
              : Math.min(cw / img.naturalWidth, ch / img.naturalHeight);
        const w = img.naturalWidth * s,
          h = img.naturalHeight * s;
        return new DOMRect(cx + (cw - w) / 2, cy + (ch - h) / 2, w, h);
      }
      return new DOMRect(cx, cy, cw, ch);
    }

    function eligible(img: HTMLImageElement): boolean {
      if (!img.isConnected || !srcOf(img)) return false;
      const r = img.getBoundingClientRect();
      const min = settings.ui.minImageSize;
      const nw = img.naturalWidth || r.width,
        nh = img.naturalHeight || r.height;
      return r.width >= min * 0.6 && r.height >= min * 0.6 && nw >= min && nh >= min;
    }

    // ------------------------------------------------------------ layout loop
    let raf = 0;
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(layout);
    };

    function layout() {
      raf = 0;
      mount();
      for (const st of states.values()) {
        if (!st.img.isConnected) {
          st.layer.remove();
          states.delete(st.img);
          continue;
        }
        if (srcOf(st.img) !== st.src) {
          // reader reused the <img> for another page
          st.layer.remove();
          states.delete(st.img);
          if (settings.ui.autoTranslate) io.observe(st.img);
          continue;
        }
        const r = contentRect(st.img);
        const off = r.width < 2 || r.height < 2 || r.bottom < -50 || r.top > innerHeight + 50;
        st.layer.classList.toggle('off', off);
        if (off) continue;
        Object.assign(st.layer.style, {
          left: r.left + 'px',
          top: r.top + 'px',
          width: r.width + 'px',
          height: r.height + 'px',
        });
        const size = `${Math.round(r.width)}x${Math.round(r.height)}`;
        if (size !== st.lastSize && st.status === 'done') {
          st.lastSize = size;
          const o = settings.ui.overlay;
          st.layer.querySelectorAll<HTMLElement>('.bubble').forEach((b) => fitText(b, o.minFontPx, o.maxFontPx));
        }
      }
    }

    addEventListener('scroll', schedule, { capture: true, passive: true });
    addEventListener('resize', schedule, { passive: true });
    setInterval(schedule, 400);

    // ------------------------------------------------------------ rendering
    function getState(img: HTMLImageElement): ImgState {
      let st = states.get(img);
      if (!st) {
        const layer = document.createElement('div');
        layer.className = 'layer';
        root.appendChild(layer);
        st = { img, src: srcOf(img), status: 'queued', layer, lastSize: '' };
        states.set(img, st);
      }
      return st;
    }

    function badge(st: ImgState, kind: 'busy' | 'error' | 'info', text: string) {
      st.layer.querySelector('.badge')?.remove();
      const b = document.createElement('div');
      b.className = 'badge' + (kind === 'busy' ? '' : ' ' + kind);
      if (kind === 'busy') b.innerHTML = '<div class="spin"></div>';
      b.append(document.createTextNode(text));
      if (kind !== 'busy') {
        b.title = 'Click to dismiss';
        b.onclick = () => b.remove();
        if (kind === 'info') setTimeout(() => b.remove(), 2500);
      }
      st.layer.appendChild(b);
    }

    function render(st: ImgState) {
      st.layer.replaceChildren();
      const res = st.result!;
      const crop: Box = res.crop ?? [0, 0, 1, 1];
      const o = settings.ui.overlay;
      for (const r of res.regions) {
        const [x, y, w, h] = r.box;
        const el = document.createElement('div');
        el.className = 'bubble';
        Object.assign(el.style, {
          left: (crop[0] + x * crop[2]) * 100 + '%',
          top: (crop[1] + y * crop[3]) * 100 + '%',
          width: w * crop[2] * 100 + '%',
          height: h * crop[3] * 100 + '%',
        });
        const span = document.createElement('span');
        span.textContent = r.translated;
        el.appendChild(span);
        if (settings.ui.showOriginalOnHover && r.original) el.title = r.original;
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          e.preventDefault();
          el.classList.toggle('peek');
        });
        st.layer.appendChild(el);
      }
      if (!res.regions.length) badge(st, 'info', 'No text found');
      else if (res.warnings?.length) badge(st, 'error', res.warnings.join('; '));
      st.lastSize = '';
      layout();
    }

    // ------------------------------------------------------------ image acquisition
    function tryCanvas(img: HTMLImageElement): string | null {
      if (!img.complete || !img.naturalWidth) return null;
      try {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext('2d')!.drawImage(img, 0, 0);
        return c.toDataURL('image/png');
      } catch {
        return null; // tainted (cross-origin)
      }
    }

    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    let captureChain: Promise<unknown> = Promise.resolve();

    /** Last resort: screenshot the visible tab and crop the image (top frame only). */
    async function captureSource(img: HTMLImageElement): Promise<{ source: ImageSource; crop: Box }> {
      if (!isTop) throw new Error('Image is cross-origin and inside an iframe; cannot capture');
      let r = contentRect(img);
      if (r.top < 0 || r.bottom > innerHeight) {
        img.scrollIntoView({ block: r.height <= innerHeight ? 'center' : 'start', behavior: 'instant' as ScrollBehavior });
        await sleep(350);
        r = contentRect(img);
      }
      const vx0 = Math.max(0, r.left),
        vy0 = Math.max(0, r.top);
      const vx1 = Math.min(innerWidth, r.right),
        vy1 = Math.min(innerHeight, r.bottom);
      if (vx1 - vx0 < 20 || vy1 - vy0 < 20) throw new Error('Image is not visible');
      const crop: Box = [(vx0 - r.left) / r.width, (vy0 - r.top) / r.height, (vx1 - vx0) / r.width, (vy1 - vy0) / r.height];
      return {
        source: { kind: 'capture', rect: { x: vx0, y: vy0, w: vx1 - vx0, h: vy1 - vy0 }, dpr: devicePixelRatio },
        crop,
      };
    }

    async function send(source: ImageSource, cacheKey?: string): Promise<ProcessResp> {
      const r = (await browser.runtime.sendMessage({ type: 'process', source, cacheKey, host: location.hostname })) as ProcessResp;
      return r ?? { ok: false, error: 'No response from background' };
    }

    async function translateImage(img: HTMLImageElement, force = false) {
      const st = getState(img);
      if (!force && (st.status === 'pending' || st.status === 'done')) return;
      st.status = 'pending';
      st.src = srcOf(img);
      st.layer.replaceChildren();
      badge(st, 'busy', settings.local.profile === 'webgpu' ? 'WebGPU OCR + translating…' : 'OCR + translating…');
      schedule();
      try {
        let resp: ProcessResp;
        let crop: Box | undefined;
        const dataUrl = st.src.startsWith('data:') || st.src.startsWith('blob:') || new URL(st.src, location.href).origin === location.origin ? tryCanvas(img) : null;
        if (dataUrl) resp = await send({ kind: 'dataUrl', dataUrl }, st.src.startsWith('data:') ? undefined : st.src);
        else {
          resp = await send({ kind: 'url', url: new URL(st.src, location.href).href, pageUrl: location.href }, st.src);
          if (!resp.ok && resp.code === 'FETCH_FAILED') {
            const c = tryCanvas(img);
            if (c) resp = await send({ kind: 'dataUrl', dataUrl: c });
            else {
              // capture must not include our own overlays; serialize (captureVisibleTab is rate-limited)
              const job = captureChain.then(async () => {
                const cap = await captureSource(img);
                root.style.visibility = 'hidden';
                hoverBtn.classList.remove('show');
                await frames();
                try {
                  return { cap, r: await send(cap.source) };
                } finally {
                  root.style.visibility = '';
                  await sleep(550);
                }
              });
              captureChain = job.catch(() => {});
              const { cap, r } = await job;
              resp = r;
              crop = cap.crop;
            }
          }
        }
        if (!resp.ok) throw new Error(resp.error);
        st.result = { ...resp.data, crop: crop ?? resp.data.crop };
        st.status = 'done';
        render(st);
      } catch (e: any) {
        st.status = 'error';
        st.error = String(e?.message ?? e);
        badge(st, 'error', '⚠ ' + st.error);
      }
    }

    // ------------------------------------------------------------ queue
    const queue: HTMLImageElement[] = [];
    let running = 0;
    function enqueue(img: HTMLImageElement, force = false) {
      const st = states.get(img);
      if (!force && st && st.status !== 'error') return;
      if (queue.includes(img)) return;
      getState(img).status = 'queued';
      queue.push(img);
      pump();
    }
    function pump() {
      while (running < 2 && queue.length) {
        const img = queue.shift()!;
        running++;
        translateImage(img, true).finally(() => {
          running--;
          pump();
        });
      }
    }

    function allImages(): HTMLImageElement[] {
      return [...document.images].filter(eligible).sort((a, b) => {
        const ra = a.getBoundingClientRect(),
          rb = b.getBoundingClientRect();
        const va = ra.bottom > 0 && ra.top < innerHeight ? 0 : 1;
        const vb = rb.bottom > 0 && rb.top < innerHeight ? 0 : 1;
        return va - vb || ra.top - rb.top;
      });
    }

    // ------------------------------------------------------------ auto mode
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const img = e.target as HTMLImageElement;
          if (!e.isIntersecting || !settings.ui.autoTranslate) continue;
          if (!img.complete) {
            img.addEventListener('load', () => eligible(img) && enqueue(img), { once: true });
            continue;
          }
          if (eligible(img)) {
            io.unobserve(img);
            enqueue(img);
          }
        }
      },
      { rootMargin: '100% 0px' },
    );
    const observeAll = () => {
      for (const img of document.images) if (!states.has(img)) io.observe(img);
    };
    const mo = new MutationObserver(() => {
      if (settings.ui.autoTranslate) observeAll();
    });

    function setAuto(on: boolean) {
      if (on) {
        observeAll();
        mo.observe(document.documentElement, { childList: true, subtree: true });
      } else {
        io.disconnect();
        mo.disconnect();
      }
    }

    // ------------------------------------------------------------ hover button
    let hoverImg: HTMLImageElement | null = null;
    let lastMove = 0;
    document.addEventListener(
      'mousemove',
      (e) => {
        if (!settings.ui.hoverButton) return;
        const now = performance.now();
        if (now - lastMove < 80) return;
        lastMove = now;
        const img = document
          .elementsFromPoint(e.clientX, e.clientY)
          .find((el): el is HTMLImageElement => el instanceof HTMLImageElement && eligible(el));
        if (img) {
          hoverImg = img;
          const r = contentRect(img);
          const st = states.get(img);
          hoverBtn.textContent = st?.status === 'done' ? '↻ 文→A' : st?.status === 'pending' ? '…' : '文→A';
          hoverBtn.style.left = Math.max(4, Math.min(innerWidth - 90, r.right - 86)) + 'px';
          hoverBtn.style.top = Math.max(4, r.top + 8) + 'px';
          hoverBtn.classList.add('show');
        } else if (!(e.target === host)) {
          hoverBtn.classList.remove('show');
        }
      },
      { passive: true },
    );
    hoverBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (!hoverImg) return;
      const st = states.get(hoverImg);
      if (st?.status === 'pending') return;
      enqueue(hoverImg, true);
    });

    // ------------------------------------------------------------ built-in translator (Chrome 138+)
    const translators = new Map<string, any>();
    async function builtinTranslate(texts: string[], from: string, to: string): Promise<string[]> {
      const T = (globalThis as any).Translator;
      if (!T) throw new Error('Chrome built-in Translator API is not available (needs Chrome 138+)');
      const key = `${from}>${to}`;
      let tr = translators.get(key);
      if (!tr) {
        const av = await T.availability({ sourceLanguage: from, targetLanguage: to });
        if (av === 'unavailable') throw new Error(`Built-in translator does not support ${key}`);
        tr = await T.create({ sourceLanguage: from, targetLanguage: to });
        translators.set(key, tr);
      }
      const out: string[] = [];
      for (const t of texts) out.push(await tr.translate(t));
      return out;
    }

    // ------------------------------------------------------------ messages
    function findImage(srcUrl?: string): HTMLImageElement | undefined {
      if (!srcUrl) return hoverImg ?? undefined;
      return [...document.images].find((i) => srcOf(i) === srcUrl || i.src === srcUrl);
    }

    browser.runtime.onMessage.addListener((msg: any, _sender, sendResponse) => {
      const m = msg as ContentRequest;
      switch (m?.type) {
        case 'builtin-translate':
          builtinTranslate(m.texts, m.from, m.to)
            .then((data) => sendResponse({ ok: true, data }))
            .catch((e) => sendResponse({ ok: false, error: String(e?.message ?? e) }));
          return true;
        case 'translate-image': {
          const img = findImage(m.srcUrl);
          if (img) enqueue(img, true);
          break;
        }
        case 'translate-page':
          allImages().forEach((img) => enqueue(img));
          break;
        case 'toggle-overlay':
          visible = !visible;
          root.classList.toggle('hidden', !visible);
          break;
        case 'clear':
          queue.length = 0;
          for (const st of states.values()) st.layer.remove();
          states.clear();
          browser.runtime.sendMessage({ type: 'clear-history' }).catch(() => {});
          if (settings.ui.autoTranslate) observeAll();
          break;
        case 'status': {
          if (!isTop) return;
          const sts = [...states.values()];
          const status: ContentStatus = {
            images: allImages().length,
            translated: sts.filter((s) => s.status === 'done').length,
            pending: sts.filter((s) => s.status === 'pending' || s.status === 'queued').length,
            visible,
          };
          sendResponse(status);
          return;
        }
      }
      if (m?.type) sendResponse({ ok: true });
      return undefined;
    });

    // ------------------------------------------------------------ init
    getSettings().then((s) => {
      settings = s;
      applyStyle();
      setAuto(s.ui.autoTranslate);
    });
    onSettingsChanged((s) => {
      const autoChanged = s.ui.autoTranslate !== settings.ui.autoTranslate;
      settings = s;
      applyStyle();
      if (autoChanged) setAuto(s.ui.autoTranslate);
      if (!s.ui.hoverButton) hoverBtn.classList.remove('show');
      for (const st of states.values()) st.lastSize = '';
      schedule();
    });
  },
});
