import type { DictEntry, DictScope } from './types';

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toRegex(e: DictEntry): RegExp | null {
  if (!e.from) return null;
  try {
    return new RegExp(e.regex ? e.from : escapeRe(e.from), e.caseSensitive ? 'g' : 'gi');
  } catch {
    return null;
  }
}

export function activeEntries(dict: DictEntry[], scope: DictScope, host: string): DictEntry[] {
  return dict.filter(
    (e) => e.enabled && e.scope === scope && e.from && (!e.site || host === e.site || host.endsWith('.' + e.site)),
  );
}

/** Simple search/replace pass (scopes `ocr` and `output`). */
export function applyReplace(text: string, entries: DictEntry[]): string {
  let out = text;
  for (const e of entries) {
    const re = toRegex(e);
    if (re) out = out.replace(re, e.to);
  }
  return out;
}

export interface Protected {
  text: string;
  /** Whole segment matched a term exactly – no MT needed */
  exact?: string;
  restore: (translated: string) => string;
}

/**
 * Glossary protection for machine translation: terms are swapped for neutral
 * placeholders that MT engines usually keep intact, then restored to the
 * user's target-language term afterwards.
 */
export function protectTerms(text: string, terms: DictEntry[]): Protected {
  const trimmed = text.trim();
  for (const e of terms) {
    const re = toRegex(e);
    if (!re) continue;
    const full = new RegExp(`^(?:${re.source})$`, re.flags.replace('g', ''));
    if (full.test(trimmed)) return { text, exact: e.to, restore: () => e.to };
  }
  const used: string[] = [];
  let out = text;
  for (const e of terms) {
    const re = toRegex(e);
    if (!re) continue;
    out = out.replace(re, () => {
      used.push(e.to);
      return ` ZX${used.length - 1}Q `;
    });
  }
  return {
    text: out,
    restore: (tr: string) =>
      used.length
        ? tr
            .replace(/\s?Z\s?X\s?(\d+)\s?Q\s?/gi, (m, i) => (used[+i] !== undefined ? ` ${used[+i]} ` : m))
            .replace(/\s{2,}/g, ' ')
            .replace(/\s+([!?.,;:…！？。、])/g, '$1')
            .trim()
        : tr,
  };
}

/** Glossary as text for LLM / VLM prompts. */
export function glossaryPrompt(terms: DictEntry[]): string {
  if (!terms.length) return '';
  return (
    'Glossary (always translate these terms exactly as given):\n' +
    terms.map((e) => `- ${e.from} => ${e.to}`).join('\n')
  );
}

export function newEntry(p: Partial<DictEntry> = {}): DictEntry {
  return {
    id: Math.random().toString(36).slice(2, 10),
    enabled: true,
    scope: 'term',
    from: '',
    to: '',
    regex: false,
    caseSensitive: false,
    site: '',
    ...p,
  };
}
