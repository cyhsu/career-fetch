"use client";

import type { CvReview } from "@/lib/cv-review";
import { useT } from "@/components/i18n-provider";

export function CvReviewPanel({ review }: { review?: CvReview | null }) {
  const t = useT();
  if (!review) return null;
  return (
    <section className="my-4 rounded-xl border border-border bg-surface p-4 text-sm print:hidden">
      <h3 className="font-medium">{t("Independent CV review")} · {review.verdict === "clear"
        ? t("No issues flagged") : review.verdict === "revise" ? t("Revisions suggested") : t("Not reviewed")}</h3>
      <p className="mt-2 whitespace-pre-wrap break-words text-muted">{review.verdict === "unavailable" ? t(review.notes) : review.notes}</p>
    </section>
  );
}
