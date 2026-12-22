import { cookies, headers } from "next/headers";
import { DEFAULT_LOCALE, LOCALE_COOKIE, makeT, normalizeLocale, pickAcceptLanguage, type Locale, type T } from "@/lib/i18n";

// The language to render. The person's own pick (the cookie the language
// switch writes) wins; with none yet, the browser's Accept-Language decides,
// so a Traditional Chinese browser opens in Traditional Chinese on the first
// visit. Otherwise English.
export async function getLocale(): Promise<Locale> {
  try {
    const picked = (await cookies()).get(LOCALE_COOKIE)?.value;
    if (picked) return normalizeLocale(picked, DEFAULT_LOCALE);
    return pickAcceptLanguage((await headers()).get("accept-language"), DEFAULT_LOCALE);
  } catch {
    // Outside a request (a build step): the default.
    return DEFAULT_LOCALE;
  }
}

export async function getT(): Promise<T> {
  return makeT(await getLocale());
}
