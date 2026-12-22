"use client";

import { useEffect, useState } from "react";
import { Lightbulb, Plus } from "lucide-react";
import { cn } from "@/lib/cn";
import { useT } from "@/components/i18n-provider";

type Tier = "core" | "related" | "stretch";
type Suggestion = { keyword: string; tier: Tier; from: string };
type Payload = { available: boolean; suggestions: Suggestion[]; salary: { min: number; max: number } | null };

const TIERS: Tier[] = ["core", "related", "stretch"];
const TIER_STYLE: Record<Tier, string> = {
  core: "border-emerald-500/30 text-emerald-800 dark:text-emerald-300",
  related: "border-brand/30 text-brand-text",
  stretch: "border-amber-500/30 text-amber-800 dark:text-amber-300",
};

const k = (n: number) => `$${Math.round(n / 1000)}k`;

/**
 * Job-search keywords from the candidate's own experience, in three tiers.
 * A tap adds one to "Roles to find"; nothing is saved to a file.
 */
export function KeywordSuggestions({
  positive,
  salaryMin,
  salaryMax,
  onAdd,
  onSalary,
}: {
  positive: string[];
  salaryMin: number;
  salaryMax: number;
  onAdd: (keyword: string) => void;
  onSalary: (min: number, max: number) => void;
}) {
  const t = useT();
  const [data, setData] = useState<Payload | null>(null);

  useEffect(() => {
    let live = true;
    fetch("/api/explore/keywords")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: Payload | null) => {
        if (live && d?.available) setData(d);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  if (!data || (!data.suggestions.length && !data.salary)) return null;
  const have = new Set(positive.map((p) => p.toLowerCase()));
  const tierLabel = (tier: Tier) =>
    tier === "core" ? t("Core: roles you've held or target") : tier === "related" ? t("Related: your skills fit") : t("Stretch: a step up or sideways");
  const salary = data.salary;
  const salaryApplied = salary && salaryMin === salary.min && salaryMax === salary.max;

  return (
    <div className="mt-2 space-y-2 rounded-lg border border-dashed border-border p-2.5">
      <p className="inline-flex items-center gap-1.5 text-[12px] font-medium text-foreground">
        <Lightbulb className="size-3.5 text-brand-text" /> {t("Suggested from your experience")}
      </p>
      {TIERS.map((tier) => {
        const list = data.suggestions.filter((s) => s.tier === tier);
        if (!list.length) return null;
        return (
          <div key={tier}>
            <p className="mb-1 text-[11px] text-faint">{tierLabel(tier)}</p>
            <div className="flex flex-wrap gap-1.5">
              {list.map((s) => {
                const added = have.has(s.keyword.toLowerCase());
                return (
                  <button
                    key={s.keyword}
                    type="button"
                    disabled={added}
                    title={t("From: {source}", { source: s.from })}
                    onClick={() => onAdd(s.keyword)}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors max-sm:min-h-[44px]",
                      added ? "border-border text-faint line-through" : cn(TIER_STYLE[tier], "hover:bg-surface-hover"),
                    )}
                  >
                    {!added && <Plus className="size-3" />}
                    {s.keyword}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
      {salary && (
        <button
          type="button"
          disabled={!!salaryApplied}
          onClick={() => onSalary(salary.min, salary.max)}
          className="text-[11px] text-brand-text underline-offset-2 hover:underline disabled:text-faint disabled:no-underline"
        >
          {salaryApplied
            ? t("Salary set from your profile")
            : t("Use your salary range: {range}", { range: salary.max ? `${k(salary.min)}–${k(salary.max)}` : `${k(salary.min)}+` })}
        </button>
      )}
      <p className="text-[11px] text-faint">{t("Related and stretch are search terms only, not claims about your experience.")}</p>
    </div>
  );
}
