import { browser } from 'wxt/browser';
import { getSettings, patchSettings } from '@/lib/settings';
import type { ContentRequest, ContentStatus, ModelDownloadProgress } from '@/lib/messages';
import type { Settings } from '@/lib/types';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

async function activeTab() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function sendTab(msg: ContentRequest): Promise<any> {
  const tab = await activeTab();
  if (!tab?.id) return;
  return browser.tabs.sendMessage(tab.id, msg).catch(() => {
    $('status').textContent = 'Cannot run on this page (reload the tab, or it is a restricted page).';
  });
}

async function main() {
  let s: Settings = await getSettings();
  const tab = await activeTab();
  let host = '';
  try {
    host = new URL(tab?.url ?? '').hostname;
  } catch {}
  $('host').textContent = host || '—';

  const renderProfile = () =>
    document
      .querySelectorAll<HTMLButtonElement>('#profile button')
      .forEach((b) => b.classList.toggle('on', b.dataset.profile === s.local.profile));
  renderProfile();
  document.querySelectorAll<HTMLButtonElement>('#profile button').forEach((b) =>
    b.addEventListener('click', async () => {
      s = await patchSettings((x) => (x.local.profile = b.dataset.profile as any));
      renderProfile();
    }),
  );

  const src = $<HTMLSelectElement>('sourceLang');
  const tgt = $<HTMLSelectElement>('targetLang');
  src.value = s.sourceLang;
  tgt.value = s.targetLang;
  src.onchange = () => patchSettings((x) => (x.sourceLang = src.value as any));
  tgt.onchange = () => patchSettings((x) => (x.targetLang = tgt.value as any));

  const auto = $<HTMLInputElement>('auto');
  const hover = $<HTMLInputElement>('hover');
  auto.checked = s.ui.autoTranslate;
  hover.checked = s.ui.hoverButton;
  auto.onchange = () => patchSettings((x) => (x.ui.autoTranslate = auto.checked));
  hover.onchange = () => patchSettings((x) => (x.ui.hoverButton = hover.checked));

  const ctx = $<HTMLTextAreaElement>('siteContext');
  ctx.value = s.siteContext[host] ?? '';
  let t: any;
  ctx.oninput = () => {
    clearTimeout(t);
    t = setTimeout(
      () =>
        patchSettings((x) => {
          if (ctx.value.trim()) x.siteContext[host] = ctx.value;
          else delete x.siteContext[host];
        }),
      400,
    );
  };

  $('translate').onclick = () => sendTab({ type: 'translate-page' }).then(refresh);
  $('toggle').onclick = () => sendTab({ type: 'toggle-overlay' }).then(refresh);
  $('clear').onclick = () => sendTab({ type: 'clear' }).then(refresh);
  $('options').onclick = (e) => {
    e.preventDefault();
    browser.runtime.openOptionsPage();
  };

  // Firefox MV3 may not grant host permissions at install time
  const perm = { origins: ['<all_urls>'] };
  const hasHost = await browser.permissions.contains(perm).catch(() => false);
  if (!hasHost) {
    $('perm').hidden = false;
    $('grant').onclick = () =>
      browser.permissions
        .request(perm)
        .then((ok) => {
          if (ok) $('perm').hidden = true;
          else $('status').textContent = 'Host access was not granted. You can also enable it in the extension Permissions settings.';
        })
        .catch((e) => {
          $('status').textContent = `Could not request host access: ${e instanceof Error ? e.message : String(e)}`;
        });
  }

  // Firefox built-in ML (browser.trial.ml) requires optional trialML permission
  if (import.meta.env.BROWSER === 'firefox' && s.local.translator === 'firefox-ml') {
    const mlPerm = { permissions: ['trialML'] as any };
    const hasMl = await browser.permissions.contains(mlPerm).catch(() => false);
    if (!hasMl) {
      $('mlPerm').hidden = false;
      $('grantMl').onclick = () =>
        browser.permissions
          .request(mlPerm)
          .then((ok) => ok && ($('mlPerm').hidden = true))
          .catch((e) => ($('status').textContent = 'Enable browser.ml.enable & extensions.ml.enabled in about:config: ' + e));
    }
  }

  browser.runtime.onMessage.addListener((msg: any) => {
    if (msg?.type !== 'model-download-progress' || !msg.progress) return;
    const p = msg.progress as ModelDownloadProgress;
    if (p.done) return;
    const pct = p.total ? Math.min(100, Math.round((p.loaded / p.total) * 100)) : 0;
    const mb = (p.loaded / 1e6).toFixed(0);
    const totMb = p.total ? `/${(p.total / 1e6).toFixed(0)} MB` : ' MB';
    $('status').textContent = `Downloading ${p.model}: ${pct}% (${mb}${totMb})`;
  });

  async function refresh() {
    const st = (await sendTab({ type: 'status' })) as ContentStatus | undefined;
    if (!st) return;
    $('toggle').textContent = st.visible ? 'Hide overlay' : 'Show overlay';
    $('status').textContent = `${st.images} images · ${st.translated} translated${st.pending ? ` · ${st.pending} in progress` : ''}`;
  }
  refresh();
  setInterval(refresh, 1500);
}

main();
