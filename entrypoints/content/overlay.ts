import type { OverlayStyle } from '@/lib/types';

function hexToRgba(hex: string, a: number) {
  const m = hex.replace('#', '').match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return hex;
  return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${a})`;
}

export function overlayCss(o: OverlayStyle): string {
  return `
:host { all: initial; }
.root { position: fixed; inset: 0; pointer-events: none; z-index: 2147483646; }
.root.hidden .layer { display: none; }
.layer { position: fixed; pointer-events: none; overflow: hidden; }
.layer.off { display: none; }
.bubble {
  position: absolute; box-sizing: border-box;
  display: flex; align-items: center; justify-content: center;
  text-align: center; overflow: hidden;
  padding: ${o.padding}px;
  background: ${hexToRgba(o.bgColor, o.bgOpacity)};
  color: ${o.textColor};
  font-family: ${o.fontFamily};
  font-weight: 600;
  line-height: 1.12;
  border-radius: 6px;
  word-break: break-word; overflow-wrap: anywhere; hyphens: auto;
  ${o.uppercase ? 'text-transform: uppercase;' : ''}
  pointer-events: auto; cursor: pointer;
  transition: opacity .15s ease;
  box-shadow: 0 0 3px 2px ${hexToRgba(o.bgColor, o.bgOpacity)};
}
.bubble span { display: block; max-width: 100%; }
.bubble.peek { opacity: 0.06; }
.badge {
  position: absolute; left: 6px; top: 6px; pointer-events: auto;
  font: 600 12px/1.3 system-ui, sans-serif; color: #fff;
  background: rgba(30, 30, 40, .82); padding: 4px 8px; border-radius: 999px;
  display: flex; gap: 6px; align-items: center; max-width: 80%;
  box-shadow: 0 2px 8px rgba(0,0,0,.25);
}
.badge.error { background: rgba(190, 30, 45, .92); cursor: pointer; white-space: normal; }
.badge.info { background: rgba(30, 110, 60, .88); cursor: pointer; }
.spin { width: 10px; height: 10px; border: 2px solid rgba(255,255,255,.35); border-top-color: #fff; border-radius: 50%; animation: s .8s linear infinite; }
@keyframes s { to { transform: rotate(360deg); } }
.hover-btn {
  position: fixed; pointer-events: auto; z-index: 2147483647;
  font: 700 13px/1 system-ui, sans-serif; color: #fff; cursor: pointer;
  background: linear-gradient(135deg, #6d5dfc, #e0457b); border: none;
  border-radius: 999px; padding: 7px 11px; box-shadow: 0 3px 12px rgba(0,0,0,.3);
  opacity: .92; display: none; align-items: center; gap: 4px;
}
.hover-btn:hover { opacity: 1; transform: scale(1.04); }
.hover-btn.show { display: flex; }
`;
}

/** Shrink-to-fit: binary search the largest font size that fits the bubble. */
export function fitText(el: HTMLElement, min: number, max: number) {
  const span = el.firstElementChild as HTMLElement | null;
  if (!span) return;
  const cs = getComputedStyle(el);
  const w = el.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
  const h = el.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
  if (w <= 0 || h <= 0) return;
  let lo = min,
    hi = Math.max(min, Math.min(max, h));
  const fits = () => span.scrollWidth <= w + 0.5 && span.offsetHeight <= h - 0.5;
  el.style.fontSize = hi + 'px';
  if (fits()) return;
  while (hi - lo > 0.5) {
    const mid = (lo + hi) / 2;
    el.style.fontSize = mid + 'px';
    if (fits()) lo = mid;
    else hi = mid;
  }
  el.style.fontSize = lo + 'px';
}
