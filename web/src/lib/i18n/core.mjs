// UI localisation core: pure and node-free, so server components, client
// components and `node --test` all load the same rules.
//
// The English source string IS the key (gettext style). A missing translation
// falls back to the English text instead of rendering a raw key, so a string
// added upstream shows up in English until someone translates it, never broken.
// Only UI chrome goes through here: user data (CV, reports, company names) and
// the canonical tracker statuses written to data/applications.md stay as-is.

import { ZH_TW } from "./zh-TW.mjs";

export const LOCALES = /** @type {const} */ (["en", "zh-TW"]);
export const DEFAULT_LOCALE = "en";
export const LOCALE_COOKIE = "career-ops-locale";

/** Names shown in the language switch, each in its own language. */
export const LOCALE_NAMES = /** @type {const} */ ({ en: "English", "zh-TW": "繁體中文" });

/** @type {Record<string, Record<string, string>>} */
const DICTIONARIES = { "zh-TW": ZH_TW };

/** @param {unknown} value @returns {value is "en" | "zh-TW"} */
export function isLocale(value) {
  return typeof value === "string" && /** @type {readonly string[]} */ (LOCALES).includes(value);
}

/** Cookie/env value → a supported locale, else the fallback. */
export function normalizeLocale(value, fallback = DEFAULT_LOCALE) {
  if (isLocale(value)) return value;
  if (typeof value === "string") {
    const tag = value.trim().toLowerCase().replace(/_/g, "-");
    // Traditional Chinese: zh-TW, zh-HK, zh-MO and zh-Hant all read it.
    if (/^zh-(tw|hk|mo|hant)\b/.test(tag)) return "zh-TW";
    const base = tag.split("-")[0];
    if (isLocale(base)) return base;
  }
  return fallback;
}

/**
 * The first supported language in an Accept-Language header, by the order the
 * browser lists them (q-values honored). Only a language the UI has counts, so
 * "zh-CN, en" picks English: Simplified Chinese readers are not served
 * Traditional characters.
 * @param {string | null | undefined} header
 * @returns {"en" | "zh-TW"}
 */
export function pickAcceptLanguage(header, fallback = DEFAULT_LOCALE) {
  if (typeof header !== "string" || !header.trim()) return fallback;
  const ranked = header
    .split(",")
    .map((part, i) => {
      const [tag, ...params] = part.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      return { tag: tag.trim(), q: q ? Number(q.slice(2)) : 1, i };
    })
    .filter((x) => x.tag && Number.isFinite(x.q) && x.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i);
  for (const { tag } of ranked) {
    const lower = tag.toLowerCase();
    if (/^zh-(tw|hk|mo|hant)\b/.test(lower)) return "zh-TW";
    if (lower === "en" || lower.startsWith("en-")) return "en";
  }
  return fallback;
}

/** Replace `{name}` placeholders; unknown placeholders are left visible. */
export function interpolate(text, vars) {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (match, name) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match,
  );
}

/** Translate one English source string for `locale`. */
export function translate(locale, key, vars) {
  const dict = DICTIONARIES[locale];
  const text = dict && Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : key;
  return interpolate(text, vars);
}

/**
 * Build the `t` function handed to components.
 *   t("Today")
 *   t("Scanned {n} portals", { n })
 *   t.n(count, "{n} role", "{n} roles")   // English picks singular/plural
 */
export function makeT(locale) {
  const t = (key, vars) => translate(locale, key, vars);
  t.n = (count, one, other, vars) => {
    const all = { n: count, ...(vars || {}) };
    if (locale === "en") return interpolate(count === 1 ? one : other, all);
    const dict = DICTIONARIES[locale] || {};
    const text = dict[other] ?? dict[one] ?? (count === 1 ? one : other);
    return interpolate(text, all);
  };
  // Same English word, different meaning (gettext msgctxt): the dictionary key
  // is "context|English"; English and untranslated contexts fall back to key.
  t.ctx = (context, key, vars) => {
    const dict = DICTIONARIES[locale] || {};
    const scoped = `${context}|${key}`;
    if (Object.prototype.hasOwnProperty.call(dict, scoped)) return interpolate(dict[scoped], vars);
    return translate(locale, key, vars);
  };
  t.locale = locale;
  return t;
}

/** BCP-47 tag for Intl date/number formatting. */
export function intlLocale(locale) {
  return locale === "zh-TW" ? "zh-TW" : "en-US";
}
