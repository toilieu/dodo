import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'wxt';

const chromeProfile = resolve(process.cwd(), '.cache/chrome-profile');
const firefoxProfile = resolve(process.cwd(), '.cache/firefox-profile');
mkdirSync(chromeProfile, { recursive: true });
mkdirSync(firefoxProfile, { recursive: true });

// See https://wxt.dev/api/config.html
export default defineConfig({
  manifestVersion: 3,
  // Data only goes to endpoints the user configures (local servers / their own API keys).
  suppressWarnings: { firefoxDataCollection: true },
  webExt: {
    chromiumProfile: chromeProfile,
    // Workaround for chrome-launcher's setBrowserPrefs() shallow-merging Default/Preferences
    // and wiping `extensions.settings` on every dev restart.
    chromiumArgs: ['--profile-directory=Dev'],
    firefoxProfile,
    keepProfileChanges: true,
  },
  vite: () => ({
    resolve: {
      // Load ort.wasm.min.mjs instead of ort.wasm.bundle.min.mjs so Vite doesn't
      // inline the 15 MB .wasm as base64 into JS bundles (we serve it from public/ort/).
      conditions: ['onnxruntime-web-use-extern-wasm'],
    },
  }),
  manifest: ({ browser }) => ({
    name: 'Manga Translator',
    description: 'OCR + translate manga images in-page (Japanese/English → English/Vietnamese). Local PaddleOCR (CPU/WASM) or any OpenAI-compatible VLM.',
    permissions: [
      'storage',
      'contextMenus',
      'activeTab',
      'tabs',
      'declarativeNetRequestWithHostAccess',
      ...(browser === 'firefox' ? [] : ['offscreen']),
    ],
    host_permissions: ['<all_urls>'],
    content_security_policy: {
      // ONNX Runtime Web runs WebAssembly
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';",
    },
    commands: {
      'translate-page': {
        suggested_key: { default: 'Alt+Shift+T' },
        description: 'Translate all manga images on the page',
      },
      'toggle-overlay': {
        suggested_key: { default: 'Alt+Shift+H' },
        description: 'Show / hide translations',
      },
    },
    action: { default_title: 'Manga Translator' },
    ...(browser === 'firefox'
      ? {
          optional_permissions: ['trialML'],
          browser_specific_settings: {
            gecko: { id: 'manga-translator@projectdodo', strict_min_version: '128.0' },
          },
        }
      : {}),
  }),
});
