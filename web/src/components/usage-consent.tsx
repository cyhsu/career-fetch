"use client";

import { useEffect, useRef, useState } from "react";
import { BarChart3 } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { useT } from "@/components/i18n-provider";
import { TOUR_STORAGE_KEY, parseTourState } from "@/lib/tour/steps.mjs";

// Asks once whether career-fetch may send one anonymous install count
// (lib/usage-ping.mjs). Shown only when the server says no answer is stored;
// closing it without choosing asks again next time, because only a yes or a
// no is an answer. Waits until the first-run tour was finished or dismissed,
// so the two dialogs never stack.
function tourSettled(): boolean {
  try {
    return parseTourState(localStorage.getItem(TOUR_STORAGE_KEY)).status !== "unseen";
  } catch {
    return true;
  }
}
export function UsageConsent({ enabled = true }: { enabled?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const yesRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    fetch("/api/usage-consent")
      .then((r) => r.json())
      .then((d: { ask?: boolean }) => { if (live && d.ask && tourSettled()) setOpen(true); })
      .catch(() => {});
    return () => { live = false; };
  }, [enabled]);

  const answer = async (value: "yes" | "no") => {
    setSaving(true);
    setError(false);
    try {
      const r = await fetch("/api/usage-consent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ answer: value }),
      });
      if (!r.ok) throw new Error(String(r.status));
      setOpen(false);
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen={open} onClose={() => setOpen(false)} labelledBy="usage-consent-title" initialFocusRef={yesRef} panelClassName="max-w-md">
      <div className="space-y-4 p-6">
        <div className="flex items-center gap-2.5">
          <BarChart3 className="size-5 text-brand-text" />
          <h2 id="usage-consent-title" className="text-lg font-semibold text-foreground">{t("Help count career-fetch users?")}</h2>
        </div>
        <p className="text-sm leading-relaxed text-muted">
          {t("career-fetch can send one anonymous count, once per install, so the project knows how many people use it.")}
        </p>
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
          <li>{t("It sends only \"+1\": no name, email, resume, jobs or settings.")}</li>
          <li>{t("The server that receives it sees your IP address, as any website does. It does not store it.")}</li>
          <li>{t("It is sent once. Saying no sends nothing, and the app works the same either way.")}</li>
        </ul>
        {error && <p role="alert" className="text-sm text-amber-800 dark:text-amber-300">{t("Your answer could not be saved. Try again.")}</p>}
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <button type="button" disabled={saving} onClick={() => void answer("no")} className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-surface disabled:opacity-50 max-sm:min-h-[44px]">
            {t("No thanks")}
          </button>
          <button ref={yesRef} type="button" disabled={saving} onClick={() => void answer("yes")} className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-brand-foreground hover:brightness-110 disabled:opacity-50 max-sm:min-h-[44px]">
            {t("Yes, count me")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
