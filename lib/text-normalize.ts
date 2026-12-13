import keepWordsEn from './data/keep-words-en.json' with { type: 'json' };
import keepWordsJa from './data/keep-words-ja.json' with { type: 'json' };
import type { DictEntry, SourceLang } from './types';

const CJK_RE = /[\u3040-\u30ff\u3400-\u9fff]/;
const KANA_RE = /[\u3040-\u30ff]/;
const LATIN_RE = /[a-zA-Z]/;

// Flatten word lists into fast lookup Sets
const EN_KEEP_SET = new Set<string>(
  Object.values(keepWordsEn.categories)
    .flat()
    .map((w) => w.toLowerCase()),
);

const JA_SKIP_SET = new Set<string>(
  Object.values(keepWordsJa.skip_standalone)
    .flat()
    .map((w) => w.toLowerCase()),
);

const JA_TRANSLIT_ENTRIES: DictEntry[] = Object.entries({
  ...keepWordsJa.keep_transliteration.english_loanwords,
  ...keepWordsJa.keep_transliteration.japanese_cultural,
}).map(([from, to], idx) => ({
  id: `builtin-ja-${idx}`,
  enabled: true,
  scope: 'term',
  from,
  to,
  regex: false,
  caseSensitive: false,
  site: '',
}));

// Valid short 1-2 letter English words that are real dialogue (not OCR noise)
const SHORT_VALID_EN = new Set([
  'i',
  'a',
  'no',
  'go',
  'hi',
  'yo',
  'oh',
  'ah',
  'ok',
  'ha',
  'me',
  'my',
  'we',
  'he',
  'it',
  'is',
  'do',
  'so',
  'up',
  'in',
  'on',
  'to',
  'be',
  'us',
  'or',
  'if',
  'by',
  'at',
  'as',
  'of',
  'an',
  'am',
]);

// Consonants-only valid interjections/abbreviations in English manga
const VALID_NO_VOWEL_EN = new Set([
  'hmm',
  'hmmm',
  'shh',
  'shhh',
  'pfft',
  'psst',
  'tsk',
  'tch',
  'grr',
  'mph',
  'hmph',
  'wtf',
  'wth',
  'brb',
  'idk',
  'tbh',
  'fyi',
  'pls',
  'plz',
  'thx',
  'sry',
  'mvp',
  'npc',
  'lvl',
  'zzz',
]);

// Hyphenated words and honorific suffixes that should keep their hyphen when joining lines
const KEEP_HYPHEN_EN = new Set(['bye-bye', 'uh-huh', 'uh-uh']);
const KEEP_HYPHEN_SUFFIX_EN = new Set([
  'senpai',
  'kouhai',
  'sensei',
  'san',
  'kun',
  'chan',
  'sama',
  'dono',
  'tan',
  'chi',
  'pyon',
  'shi',
  'nii',
  'nee',
  'niisan',
  'neesan',
  'niichan',
  'neechan',
]);

const HONORIFIC_SUFFIX_RE = new RegExp(
  `\\b([a-z]{2,})-(${[...KEEP_HYPHEN_SUFFIX_EN].join('|')})\\b`,
  'g',
);

/**
 * Convert predominantly ALL-CAPS English manga dialogue to natural sentence case.
 * Leaves normal mixed-case text untouched.
 */
export function normalizeAllCapsEn(text: string): string {
  const letters = text.match(/[a-zA-Z]/g);
  if (!letters || letters.length < 4) return text;
  const upper = letters.filter((ch) => ch >= 'A' && ch <= 'Z').length;
  if (upper / letters.length < 0.85) return text;

  let s = text.toLowerCase();
  // Capitalize first letter of string and after sentence-ending punctuation
  s = s.replace(/(^|[.!?…~]\s+)(["'([「『]*)([a-z])/g, (_m, sep, quote, ch) => `${sep}${quote}${ch.toUpperCase()}`);
  // Capitalize pronoun "I" and its contractions ("I'm", "I've", "I'll", "I'd")
  s = s.replace(/\bi(?=(?:'(?:m|ve|ll|d))?\b)/g, 'I');
  // Capitalize names before Japanese honorifics ("kasumi-chan" -> "Kasumi-chan")
  s = s.replace(HONORIFIC_SUFFIX_RE, (_m, name: string, suf: string) => `${name[0].toUpperCase()}${name.slice(1)}-${suf}`);
  return s;
}

function resolveLang(text: string, lang: SourceLang): 'ja' | 'en' {
  if (lang === 'ja' || lang === 'en') return lang;
  return CJK_RE.test(text) ? 'ja' : 'en';
}

/**
 * Clean OCR noise and fix common manga OCR recognition errors before filtering/translation.
 */
export function normalizeOcrText(raw: string, lang: SourceLang = 'auto'): string {
  if (!raw) return '';

  // 1. Unicode NFKC (converts full-width ASCII and half-width katakana to standard forms)
  let t = raw.normalize('NFKC');

  // 2. Strip control chars, zero-width chars, replacement char
  t = t.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200D\uFEFF\uFFFD]/g, '');

  // 3. Normalize smart quotes & dashes
  t = t
    .replace(/[“”„‟]/g, '"')
    .replace(/[‘’‚‛`´]/g, "'")
    .replace(/\.{4,}/g, '...')
    .replace(/…{2,}/g, '…')
    .replace(/!{3,}/g, '!!')
    .replace(/\?{3,}/g, '??')
    .replace(/！{3,}/g, '！！')
    .replace(/？{3,}/g, '？？');

  // 4. Strip box-border / speedline artifact symbols at edges
  t = t.replace(/^[\s|_\\^•·■□◆◇●○★☆※]+|[\s|_\\^•·■□◆◇●○★☆※]+$/g, '');

  // Collapse whitespace
  t = t.replace(/\s+/g, ' ').trim();
  if (!t) return '';

  const eff = resolveLang(t, lang);

  if (eff === 'en') {
    // Fix line-break hyphenation ("some- thing" -> "something"), except intentional hyphenated words / JP honorifics
    t = t.replace(/\b([a-zA-Z]{2,})-\s+([a-zA-Z]{2,})\b/g, (_m, a, b) =>
      KEEP_HYPHEN_EN.has(`${a}-${b}`.toLowerCase()) || KEEP_HYPHEN_SUFFIX_EN.has(b.toLowerCase())
        ? `${a}-${b}`
        : `${a}${b}`,
    );

    // Fix pipe "|" misread for "I" in manga uppercase lettering (e.g., "|'M", "|T", "W|LL", " | ")
    t = t
      .replace(/(^|\s)\|(?!\S)/g, '$1I')
      .replace(/(^|\s)\|(?=['a-zA-Z])/g, '$1I')
      .replace(/(?<=[a-zA-Z])\|(?=[a-zA-Z]|$)/g, 'I');

    // Fix digits misread inside English words: 0 -> O, 1 -> I, 5 -> S
    t = t
      .replace(/(?<=[A-Za-z])0(?=[A-Za-z])/g, (_m, offset, str) => {
        const prev = str[offset - 1];
        return prev >= 'a' && prev <= 'z' ? 'o' : 'O';
      })
      .replace(/(?<=[A-Z]{2})0(?=\b)/g, 'O')
      .replace(/\b([NSDGTW])0\b/g, '$1O')
      .replace(/(?<=[A-Za-z])1(?=[A-Za-z])/g, (_m, offset, str) => {
        const prev = str[offset - 1];
        return prev >= 'a' && prev <= 'z' ? 'i' : 'I';
      })
      .replace(/(?<=[A-Za-z])5(?=[A-Za-z])/g, (_m, offset, str) => {
        const prev = str[offset - 1];
        return prev >= 'a' && prev <= 'z' ? 's' : 'S';
      });

    // Remove stray spaces before punctuation and inside contractions ("don 't" -> "don't")
    t = t
      .replace(/\s+([!?.,;:])/g, '$1')
      .replace(/([a-zA-Z])\s+'\s*([a-zA-Z]{1,2})\b/g, "$1'$2");

    // Convert ALL-CAPS manga lettering to sentence case so NMT (e.g. Bergamot)
    // doesn't fragment subwords, truncate mid-UTF8, or degrade translation quality.
    t = normalizeAllCapsEn(t);
  } else {
    // Japanese: remove stray spaces between CJK characters
    t = t.replace(/(?<=[\u3040-\u30ff\u3400-\u9fff])\s+(?=[\u3040-\u30ff\u3400-\u9fff])/g, '');

    // Fix prolonged sound mark misread as ASCII hyphen/dash after kana (e.g. "オッケ-" -> "オッケー")
    t = t.replace(/(?<=[\u3040-\u30ff])[-―─ー]+/g, (m) => 'ー'.repeat(Math.min(m.length, 2)));
  }

  return t.replace(/\s+/g, ' ').trim();
}

/**
 * Detect OCR garbage / noise strings that should be dropped completely (no translation, no box).
 */
export function isGarbageOcr(text: string, lang: SourceLang = 'auto'): boolean {
  const t = text.trim();
  if (!t) return true;

  // Only punctuation, symbols, whitespace, or pure numbers
  if (/^[\s\p{P}\p{S}0-9]+$/u.test(t)) return true;

  // High ratio of non-word/non-CJK junk symbols
  const validChars = (t.match(/[\p{L}\p{N}\s.,!?'":;\-…！？。、ー〜~]/gu) ?? []).length;
  if (validChars / t.length < 0.55) return true;

  const eff = resolveLang(t, lang);

  if (eff === 'en') {
    const lettersOnly = t.replace(/[^a-zA-Z]/g, '');
    if (!lettersOnly) return true;

    // 1-2 letter isolated fragments that aren't real short words
    if (lettersOnly.length <= 2 && !SHORT_VALID_EN.has(lettersOnly.toLowerCase())) {
      return true;
    }

    // Same single letter repeated 4+ times (e.g. "xxxx", "lllll") unless handled by keep-words
    if (/^([a-zA-Z])\1{3,}$/.test(lettersOnly) && !shouldSkipStandalone(t, 'en')) {
      return true;
    }

    // Single token with 4+ consonants and zero vowels (classic OCR gibberish like "xrkpt", "mnbv")
    const words = t
      .toLowerCase()
      .split(/\s+/)
      .map((w) => w.replace(/[^a-z]/g, ''))
      .filter(Boolean);
    if (
      words.length === 1 &&
      words[0].length >= 4 &&
      !/[aeiouy]/.test(words[0]) &&
      !VALID_NO_VOWEL_EN.has(words[0]) &&
      !EN_KEEP_SET.has(words[0])
    ) {
      return true;
    }
  } else {
    // Japanese: only prolonged marks or small kana / stray punctuation
    const core = t.replace(/[\s\p{P}\p{S}ー〜~]/gu, '');
    if (!core) return true;
    // Must contain at least one CJK or Latin character
    if (!CJK_RE.test(core) && !LATIN_RE.test(core)) return true;
    // Single isolated small kana (っ, ッ, ゃ, ゅ, ょ, ぁ, ぃ, ぅ, ぇ, ぉ) is almost always OCR noise
    if (/^[ぁぃぅぇぉっゃゅょァィゥェォッャュョ]$/.test(core)) return true;
  }

  return false;
}

/** Strip outer punctuation/emotion symbols for standalone keep-word matching. */
function stripEdgePunct(s: string): string {
  return s
    .replace(/^[\s\p{P}\p{S}…！？。、〜~♪♥♡★☆「」『』（）()【】]+|[\s\p{P}\p{S}…！？。、〜~♪♥♡★☆「」『』（）()【】]+$/gu, '')
    .trim();
}

/** Check if a single normalized English token (with optional elongation like "yeeeah", "okaaay") is in EN_KEEP_SET. */
function matchesEnKeepToken(token: string): boolean {
  const clean = stripEdgePunct(token).toLowerCase();
  if (!clean) return false;
  if (EN_KEEP_SET.has(clean)) return true;
  // Collapse 3+ repeated chars to 2 ("cuuute" -> "cuute", "woooow" -> "woow") and to 1 ("cute", "wow")
  const c2 = clean.replace(/(.)\1{2,}/g, '$1$1');
  if (EN_KEEP_SET.has(c2)) return true;
  const c1 = clean.replace(/(.)\1+/g, '$1');
  if (EN_KEEP_SET.has(c1)) return true;
  return false;
}

/** Check if a normalized Japanese string matches JA_SKIP_SET. */
function matchesJaSkip(text: string): boolean {
  const clean = stripEdgePunct(text);
  if (!clean) return false;
  const lower = clean.toLowerCase();
  if (JA_SKIP_SET.has(lower)) return true;

  // Strip trailing elongation / glottal stop ("ドンッ" -> "ドン", "シーンー" -> "シーン")
  const trimmedTail = lower.replace(/[ーっッ]+$/g, '');
  if (trimmedTail && JA_SKIP_SET.has(trimmedTail)) return true;

  // Collapse repeated prolonged marks ("シーーーーン" -> "シーン")
  const collapsed = lower.replace(/ー{2,}/g, 'ー');
  if (JA_SKIP_SET.has(collapsed)) return true;

  return false;
}

/**
 * Return true if the text stands alone as a keep-as-is / SFX / interjection word
 * (e.g., "OK!!!", "Cute~", "Yeah, yeah...", "あっ!", "ドンッ"),
 * meaning it should NOT be translated and should NOT render an overlay box.
 */
export function shouldSkipStandalone(text: string, lang: SourceLang = 'auto'): boolean {
  const clean = stripEdgePunct(text);
  if (!clean) return true;

  const eff = resolveLang(clean, lang);

  if (eff === 'en') {
    // Full phrase check first (handles multi-word entries like "level up", "game over", "bye-bye")
    if (matchesEnKeepToken(clean)) return true;

    // Allow short combinations of up to 3 keep-words (e.g. "Oh, okay!", "Yeah, yeah...", "Haha, nice!")
    const tokens = clean
      .split(/[\s,!?;:…]+/)
      .map((t) => stripEdgePunct(t))
      .filter(Boolean);
    if (tokens.length > 0 && tokens.length <= 3 && tokens.every(matchesEnKeepToken)) {
      return true;
    }
    return false;
  }

  // Japanese (also check EN keep list if it's pure Latin inside a JA manga)
  if (!CJK_RE.test(clean) && LATIN_RE.test(clean)) {
    return shouldSkipStandalone(clean, 'en');
  }
  if (matchesJaSkip(clean)) return true;

  // Check short JA sequences split by spaces/punctuation (e.g. "あっ、ふふっ")
  if (KANA_RE.test(clean)) {
    const parts = clean
      .split(/[\s、。！？!?,…・]+/)
      .map((p) => stripEdgePunct(p))
      .filter(Boolean);
    if (parts.length > 1 && parts.length <= 3 && parts.every(matchesJaSkip)) {
      return true;
    }
  }
  return false;
}

/**
 * Built-in transliteration glossary entries (e.g., Japanese Katakana/cultural terms -> EN/Romaji).
 * Place after user-defined glossary entries so user rules always take precedence.
 */
export function builtinTransliterationTerms(lang: SourceLang): DictEntry[] {
  if (lang === 'en') return [];
  return JA_TRANSLIT_ENTRIES;
}

/**
 * Neutralize overly formal/stiff Vietnamese pronouns from machine translation
 * and omit redundant subject pronouns in short manga lines where natural.
 */
export function normalizeVietnamesePronouns(text: string): string {
  let t = text.trim();
  if (!t) return '';

  // 1. Omit redundant leading subject pronouns in common short manga expressions
  const omitLeading: Array<[RegExp, string]> = [
    [/^(?:tôi|mình)\s+(xin lỗi|cảm ơn|cám ơn|hiểu rồi|biết rồi|không sao|không quan tâm|không thể tin được|đã nói rồi|thật sự xin lỗi)\b/i, '$1'],
    [/^(?:bạn|ngài|quý vị)\s+(có ổn không|ổn chứ|ổn không|đang làm gì|nói gì|đi đâu|sao thế|sao vậy|có chắc không|muốn gì|hiểu không|biết không)\b/i, '$1'],
  ];
  for (const [re, rep] of omitLeading) {
    t = t.replace(re, (_, rest: string) => rest.charAt(0).toUpperCase() + rest.slice(1));
  }

  // 2. Soften stiff MT pronouns ("quý vị", "các bạn", "bạn" -> neutral "cậu" / "mọi người")
  // Carefully avoid replacing "bạn" when used as the noun "friend" (e.g. "là bạn", "trở thành bạn", "người bạn", "bạn bè").
  const NOUN_BAN_BEFORE =
    /(?:^|\s)(?:là|thành|trở thành|làm|người|một|những|của|như|kết|tình|đôi|đứa|thằng|con|hai|mấy|nhóm)\s+$/i;
  const NOUN_BAN_AFTER = /^\s+(?:bè|thân|học|cùng|gái|trai|đồng|tốt|mới|cũ|thời|nhỏ|ấy|đó|này)\b/i;

  t = t
    .replace(/\bQuý vị\b/g, 'Mọi người')
    .replace(/\bquý vị\b/g, 'mọi người')
    .replace(/\bCác bạn\b/g, 'Các cậu')
    .replace(/\bcác bạn\b/g, 'các cậu')
    .replace(/\b(Bạn|bạn)\b/g, (match, _p1, offset: number, str: string) => {
      const before = str.slice(Math.max(0, offset - 20), offset);
      const after = str.slice(offset + match.length, offset + match.length + 16);
      if (NOUN_BAN_BEFORE.test(before) || NOUN_BAN_AFTER.test(after)) return match;
      return match[0] === 'B' ? 'Cậu' : 'cậu';
    });

  return t.replace(/\s+/g, ' ').trim();
}
