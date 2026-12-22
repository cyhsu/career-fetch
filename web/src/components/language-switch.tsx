"use client";

import { Languages } from "lucide-react";
import { LOCALES, LOCALE_NAMES, type Locale } from "@/lib/i18n";
import { useLocale, useT } from "@/components/i18n-provider";

// Sidebar language picker. English is the source text; a string with no
// translation yet still shows in English.
export function LanguageSwitch() {
  const t = useT();
  const { locale, setLocale } = useLocale();
  return (
    // An icon-sized control: the select sits invisibly over the globe icon, so
    // the native picker opens on click and the sidebar foot stays one row.
    <label className="relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted hover:bg-surface-hover hover:text-foreground" title={t("Language")} data-tour="language">
      <Languages className="size-4" aria-hidden />
      <select
        value={locale}
        onChange={(e) => setLocale(e.target.value as Locale)}
        aria-label={t("Language")}
        className="absolute inset-0 cursor-pointer opacity-0"
      >
        {LOCALES.map((l) => (
          <option key={l} value={l}>{LOCALE_NAMES[l]}</option>
        ))}
      </select>
    </label>
  );
}
