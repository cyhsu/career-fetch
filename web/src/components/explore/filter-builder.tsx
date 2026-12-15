"use client";

import { useState } from "react";
import { X, Ban, Clock, MapPin, ChevronDown, SlidersHorizontal, DollarSign, Building2, Briefcase } from "lucide-react";
import { cn } from "@/lib/cn";
import {
  ATS_LABEL,
  ATS_SOURCES,
  EMPLOYMENT_TYPES,
  WORKPLACE_TYPES,
  cleanChips,
  type AtsSource,
  type EmploymentType,
  type ExploreFilters,
  type WorkplaceType,
} from "@/lib/explore";
import { commitsOnPaste, commitsOnType, splitChipText } from "@/lib/chip-text.mjs";
import { useT } from "@/components/i18n-provider";
import { KeywordSuggestions } from "./keyword-suggestions";
import type { T } from "@/lib/i18n";

function translateRecency(t: T, label: string): string {
  switch (label) {
    case "24h":
      return t("24h");
    case "3d":
      return t("3d");
    case "7d":
      return t("7d");
    case "14d":
      return t("14d");
    case "30d":
      return t("30d");
    default:
      return label;
  }
}

const RECENCY = [
  { label: "24h", days: 1 },
  { label: "3d", days: 3 },
  { label: "7d", days: 7 },
  { label: "14d", days: 14 },
  { label: "30d", days: 30 },
];

const STYLE = `
.co-fb__chip{display:inline-flex;align-items:center;gap:.3rem;border-radius:999px;padding:.2rem .5rem .2rem .6rem;font-size:12.5px;line-height:1.2;border:1px solid transparent}
.co-fb__chip button{display:inline-flex;opacity:.6;transition:opacity .15s}
.co-fb__chip button:hover{opacity:1}
.co-fb__chip.inc{color:hsl(26 78% 42%);background:hsl(26 73% 51% / .11);border-color:hsl(26 73% 51% / .26)}
html.dark .co-fb__chip.inc{color:hsl(26 86% 70%);background:hsl(26 80% 55% / .14);border-color:hsl(26 80% 55% / .28)}
.co-fb__field{display:flex;flex-wrap:wrap;gap:.4rem;align-items:center;min-height:2.6rem;padding:.45rem .55rem;border-radius:.7rem}
.co-fb__field input{flex:1;min-width:7rem;background:transparent;border:none;outline:none;font-size:13.5px;color:inherit}
.co-fb__field input::placeholder{color:var(--co-faint,hsl(0 0% 60%))}
@media (max-width:639px){.co-fb__chip button{min-width:44px;min-height:44px;justify-content:center}.co-fb__chip{min-height:44px}.co-fb__field{min-height:44px}.co-fb__field input{min-height:32px}}
`;

function KeywordField({
  values,
  tone,
  placeholder,
  ariaLabel,
  describedBy,
  onChange,
}: {
  values: string[];
  tone: "inc" | "exc";
  placeholder: string;
  ariaLabel?: string;
  describedBy?: string;
  onChange: (v: string[]) => void;
}) {
  const [draft, setDraft] = useState("");
  const t = useT();
  // Split only on UNAMBIGUOUS item separators (comma / newline / semicolon) — never
  // bare spaces, which are legitimate inside multi-word entries ("AI platform",
  // "New York", "Costa Rica"). A space-only paste stays one chip on purpose (#1147).
  // An entry in double quotes keeps its separators: "Portland, OR" is one chip (#7424).
  const commit = (text: string) => {
    const next = cleanChips([...values, ...splitChipText(text)]);
    onChange(next);
    setDraft("");
  };
  return (
    <div className={cn("co-fb__field border border-border bg-surface/40 focus-within:border-brand/40 transition-colors")}>
      {values.map((v) => (
        <span key={v} className={cn("co-fb__chip", tone === "inc" ? "inc" : "border-border bg-surface-hover text-muted")}>
          {tone === "exc" && <Ban className="size-3 opacity-70" />}
          {v}
          <button type="button" aria-label={t("Remove {value}", { value: v })} onClick={() => onChange(values.filter((x) => x !== v))}>
            <X className="size-3" />
          </button>
        </span>
      ))}
      <input
        aria-label={ariaLabel}
        aria-describedby={describedBy}
        value={draft}
        onChange={(e) => {
          const val = e.target.value;
          if (commitsOnType(val)) commit(val);
          else setDraft(val);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && draft.trim()) {
            e.preventDefault();
            commit(draft);
          } else if (e.key === "Backspace" && !draft && values.length) {
            onChange(values.slice(0, -1));
          }
        }}
        onPaste={(e) => {
          e.preventDefault();
          const text = e.clipboardData.getData("text");
          const merged = draft + text;
          // Only commit to chips when the paste contains item separators
          // outside quotes. A plain-text paste (e.g. pasting "-EMEA" after
          // typing "Remote") stays in the input field so the user can keep editing.
          if (commitsOnPaste(merged)) commit(merged);
          else setDraft(merged);
        }}
        onBlur={() => draft.trim() && commit(draft)}
        placeholder={values.length ? "" : placeholder}
      />
    </div>
  );
}

// A comma ends an entry unless the entry is quoted (#7424). The placeholder shows
// that only while a box is empty, so the rule is also stated under the boxes, and
// each location box names its hint in aria-describedby so a screen reader reads it.
const QUOTE_HINT_CITY = "explore-quote-hint-city";
const QUOTE_HINT_MORE = "explore-quote-hint-more";

// Salary steps in annual USD. 0 = no limit.
const SALARY_STEPS = [0, 60_000, 80_000, 100_000, 120_000, 140_000, 160_000, 180_000, 200_000, 250_000, 300_000];

function salaryText(t: T, n: number, none: string): string {
  return n ? `$${Math.round(n / 1000)}k` : t(none);
}

function workplaceText(t: T, w: WorkplaceType): string {
  return w === "remote" ? t("Remote") : w === "hybrid" ? t("Hybrid") : t("On-site");
}

function employmentText(t: T, e: EmploymentType): string {
  switch (e) {
    case "full_time":
      return t("Full-time");
    case "part_time":
      return t("Part-time");
    case "contract":
      return t("Contract");
    case "temporary":
      return t("Temporary");
    case "internship":
      return t("Internship");
  }
}

function Toggles<V extends string>({
  values,
  selected,
  label,
  onChange,
}: {
  values: readonly V[];
  selected: V[];
  label: (v: V) => string;
  onChange: (next: V[]) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {values.map((v) => {
        const on = selected.includes(v);
        return (
          <button
            key={v}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? selected.filter((x) => x !== v) : [...selected, v])}
            className={cn(
              "rounded-full border px-2.5 py-1 text-xs font-medium transition-colors max-sm:min-h-[44px]",
              on ? "border-brand/40 bg-brand-soft text-brand-text" : "border-border text-muted hover:text-foreground",
            )}
          >
            {label(v)}
          </button>
        );
      })}
    </div>
  );
}

function QuoteHint({ id }: { id: string }) {
  const t = useT();
  return <p id={id} className="mt-1 text-[11px] text-faint">{t("An entry with a comma goes in double quotes: \"Portland, OR\".")}</p>;
}

function Label({ children, hint }: { children: React.ReactNode; hint?: string }) {
  return (
    <div className="mb-1.5 flex items-baseline justify-between gap-4">
      <span className="text-[13px] font-medium text-foreground">{children}</span>
      {hint && <span className="ml-4 text-right text-[11px] text-faint">{hint}</span>}
    </div>
  );
}

export function FilterBuilder({
  filters,
  onChange,
  seededFrom = [],
  disabled = false,
}: {
  filters: ExploreFilters;
  onChange: (f: ExploreFilters) => void;
  seededFrom?: string[];
  disabled?: boolean;
}) {
  const [advanced, setAdvanced] = useState(false);
  const t = useT();
  const set = (patch: Partial<ExploreFilters>) => onChange({ ...filters, ...patch });
  const toggleAts = (a: AtsSource) => {
    const has = filters.ats.includes(a);
    const next = has ? filters.ats.filter((x) => x !== a) : [...filters.ats, a];
    set({ ats: next.length ? next : filters.ats });
  };

  return (
    <fieldset disabled={disabled} className="space-y-4">
      <style>{STYLE}</style>

      <div>
        <Label hint={filters.positive.length === 0 ? t("empty = every fresh posting") : undefined}>{t("Roles to find")}</Label>
        <KeywordField ariaLabel={t("Roles to find")} values={filters.positive} tone="inc" placeholder={t("AI platform, ML infrastructure, staff engineer…")} onChange={(v) => set({ positive: v })} />
        {seededFrom.length > 0 && filters.positive.length > 0 && (
          <p className="mt-1 text-[11px] text-faint">{t("Seeded from your {sources} — edit freely.", { sources: seededFrom.join(" + ") })}</p>
        )}
        <KeywordSuggestions
          positive={filters.positive}
          salaryMin={filters.salaryMin}
          salaryMax={filters.salaryMax}
          onAdd={(kw) => set({ positive: cleanChips([...filters.positive, kw]) })}
          onSalary={(min, max) => set({ salaryMin: min, salaryMax: max })}
        />
      </div>

      <div>
        <Label>{t("Exclude")}</Label>
        <KeywordField ariaLabel={t("Exclude")} values={filters.negative} tone="exc" placeholder={t("manager, sales, contract…")} onChange={(v) => set({ negative: v })} />
      </div>

      <div>
        <Label hint={t("matches any city, region, country, or Remote")}>
          <span className="inline-flex items-center gap-1.5">
            <MapPin className="size-3.5 text-muted" /> {t("City or location")}
          </span>
        </Label>
        <KeywordField
          values={filters.allow}
          tone="inc"
          placeholder={t("Austin, \"Portland, OR\", Remote…")}
          ariaLabel={t("City or location")}
          describedBy={QUOTE_HINT_CITY}
          onChange={(v) => set({ allow: v })}
        />
        <QuoteHint id={QUOTE_HINT_CITY} />
      </div>

      <div className="flex flex-wrap items-end gap-x-8 gap-y-4">
        <div className="min-w-[18rem]">
          <Label hint={t("postings published in this window")}>
            <span className="inline-flex items-center gap-1.5">
              <Clock className="size-3.5 text-muted" /> {t("Posted within")}
            </span>
          </Label>
          <div className="inline-flex rounded-lg border border-border bg-surface/40 p-0.5">
            {RECENCY.map((r) => (
              <button
                key={r.days}
                type="button"
                onClick={() => set({ sinceDays: r.days })}
                className={cn(
                  "rounded-md px-2.5 py-1 text-xs font-medium transition-colors max-sm:min-h-[44px]",
                  filters.sinceDays === r.days ? "bg-brand-soft text-brand-text" : "text-muted hover:text-foreground",
                )}
              >
                {translateRecency(t, r.label)}
              </button>
            ))}
          </div>
        </div>

        <div>
          <Label hint={filters.ats.length === 0 ? t("pick at least one") : undefined}>{t("Sources")}</Label>
          <div className="flex flex-wrap gap-1.5">
            {ATS_SOURCES.map((a) => {
              const on = filters.ats.includes(a);
              return (
                <button
                  key={a}
                  type="button"
                  onClick={() => toggleAts(a)}
                  className={cn(
                    "rounded-full border px-2.5 py-1 text-xs font-medium transition-colors max-sm:min-h-[44px]",
                    on ? "border-brand/40 bg-brand-soft text-brand-text" : "border-border text-muted hover:text-foreground",
                  )}
                >
                  {ATS_LABEL[a]}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div>
        <Label hint={t("annual USD; postings with no salary are kept and labeled")}>
          <span className="inline-flex items-center gap-1.5">
            <DollarSign className="size-3.5 text-muted" /> {t("Salary range")}
          </span>
        </Label>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            aria-label={t("Minimum salary")}
            value={filters.salaryMin}
            onChange={(e) => {
              const min = Number(e.target.value);
              set({ salaryMin: min, salaryMax: filters.salaryMax && filters.salaryMax < min ? 0 : filters.salaryMax });
            }}
            className="rounded-md border border-border bg-surface px-2 py-1 max-sm:min-h-[44px]"
          >
            {SALARY_STEPS.map((n) => (
              <option key={n} value={n}>
                {salaryText(t, n, "No minimum")}
              </option>
            ))}
          </select>
          <span className="text-faint">{t("to")}</span>
          <select
            aria-label={t("Maximum salary")}
            value={filters.salaryMax}
            onChange={(e) => set({ salaryMax: Number(e.target.value) })}
            className="rounded-md border border-border bg-surface px-2 py-1 max-sm:min-h-[44px]"
          >
            {SALARY_STEPS.filter((n) => n === 0 || n >= filters.salaryMin).map((n) => (
              <option key={n} value={n}>
                {salaryText(t, n, "No maximum")}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
        <div>
          <Label hint={filters.workplace.length === 0 ? t("any") : undefined}>{t("Workplace")}</Label>
          <Toggles values={WORKPLACE_TYPES} selected={filters.workplace} label={(v) => workplaceText(t, v)} onChange={(v) => set({ workplace: v })} />
        </div>
        <div>
          <Label hint={filters.employment.length === 0 ? t("any") : undefined}>
            <span className="inline-flex items-center gap-1.5">
              <Briefcase className="size-3.5 text-muted" /> {t("Employment type")}
            </span>
          </Label>
          <Toggles values={EMPLOYMENT_TYPES} selected={filters.employment} label={(v) => employmentText(t, v)} onChange={(v) => set({ employment: v })} />
        </div>
      </div>
      <p className="-mt-2 text-[11px] text-faint">{t("A posting that doesn't say its workplace or employment type is kept.")}</p>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label hint={filters.onlyCompanies.length === 0 ? t("empty = any company") : undefined}>
            <span className="inline-flex items-center gap-1.5">
              <Building2 className="size-3.5 text-muted" /> {t("Only these companies")}
            </span>
          </Label>
          <KeywordField ariaLabel={t("Only these companies")} values={filters.onlyCompanies} tone="inc" placeholder={t("Stripe, Datadog…")} onChange={(v) => set({ onlyCompanies: v })} />
        </div>
        <div>
          <Label>{t("Skip these companies")}</Label>
          <KeywordField ariaLabel={t("Skip these companies")} values={filters.excludeCompanies} tone="exc" placeholder={t("A company you left…")} onChange={(v) => set({ excludeCompanies: v })} />
        </div>
      </div>

      <button
        type="button"
        onClick={() => setAdvanced((v) => !v)}
        className="inline-flex items-center gap-1.5 text-[12px] text-muted hover:text-foreground transition-colors max-sm:min-h-[44px]"
      >
        <SlidersHorizontal className="size-3.5" />
        {t("More location controls & scan depth")}
        <ChevronDown className={cn("size-3.5 transition-transform", advanced && "rotate-180")} />
      </button>

      {advanced && (
        <div className="space-y-3 rounded-xl border border-border bg-surface/30 p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label hint={t("rescues a multi-location posting")}>{t("Always include")}</Label>
              <KeywordField ariaLabel={t("Always include")} describedBy={QUOTE_HINT_MORE} values={filters.alwaysAllow} tone="inc" placeholder={t("Seattle…")} onChange={(v) => set({ alwaysAllow: v })} />
            </div>
            <div>
              <Label hint={t("unless Always include also matches")}>{t("Exclude locations")}</Label>
              <KeywordField ariaLabel={t("Exclude locations")} describedBy={QUOTE_HINT_MORE} values={filters.block} tone="exc" placeholder={t("Florida…")} onChange={(v) => set({ block: v })} />
            </div>
          </div>
          <div>
            <Label hint={t("hard reject — overrides Always include")}>{t("Never include")}</Label>
            <KeywordField ariaLabel={t("Never include")} describedBy={QUOTE_HINT_MORE} values={filters.blockHard} tone="exc" placeholder={t("Alaska, Hawaii…")} onChange={(v) => set({ blockHard: v })} />
            <QuoteHint id={QUOTE_HINT_MORE} />
          </div>
          <div>
            <Label hint={t("{n} companies / source", { n: filters.limitPerAts })}>{t("Scan depth")}</Label>
            <input
              type="range"
              min={50}
              max={500}
              step={50}
              value={filters.limitPerAts}
              aria-label={t("Scan depth")}
              onChange={(e) => set({ limitPerAts: Number(e.target.value) })}
              className="w-full accent-brand"
            />
          </div>
        </div>
      )}
    </fieldset>
  );
}
