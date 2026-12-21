"use client";

import { useCallback, useEffect, useState } from "react";
import { useT } from "@/components/i18n-provider";
import { mayShareQuestion, reusableQuestion, validReusableAnswer } from "@/lib/apply/reusable-question.mjs";

type Saved = { answer: string; version: string; expires_at: string | null; legacy: boolean; incompatible: boolean };
type Group = {
  key: string; question: string; shareable: boolean;
  items: { id: string; report_num: number; company: string; role: string; question: string;
    options: string[] | null; maxLength: number | null; reason: string }[];
};
type Inbox = {
  revision: number; groups: Group[];
  grants: { id: string; question: string; scope: string; expires_at: string; confirmed_at: string; reports: number[] }[];
};

async function requestAnswer<T>(body: Record<string, unknown>): Promise<T> {
  const response = await fetch("/api/answers/reuse", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Cannot access saved answers.");
  return result;
}

export function ReusableAnswer({ label, value, onUse, maxLength, options }: {
  label: string; value: string; onUse: (answer: string) => void; maxLength?: number; options?: string[];
}) {
  const t = useT();
  const question = mayShareQuestion(label) ? reusableQuestion(label) : null;
  const [record, setRecord] = useState<Saved | null>(null);
  const saved = record?.answer;
  const [expiry, setExpiry] = useState("");
  const lookup = JSON.stringify({ question, options, maxLength, action: "lookup" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!question) return;
    let active = true;
    setRecord(null);
    setError("");
    requestAnswer<Saved>(JSON.parse(lookup))
      .then(answer => { if (active) setRecord(answer); })
      .catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [question, lookup]);

  async function change(action: "save" | "forget" | "use") {
    setBusy(true);
    setError("");
    try {
      if (action === "use") {
        const latest = await requestAnswer<Saved>(JSON.parse(lookup));
        setRecord(latest);
        if (latest.version !== record?.version || !latest.answer) throw new Error("Saved answer changed. Reload first.");
        onUse(latest.answer);
      } else {
        setRecord(await requestAnswer<Saved>({ action, question, options, maxLength, version: record?.version,
          answer: value, confirmed: true, scope: "future", expires_at: expiry ? new Date(expiry).toISOString() : undefined }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Cannot access saved answers.");
    } finally {
      setBusy(false);
    }
  }

  if (!question) return null;
  return (
    <div className="mt-2 space-y-1 text-xs text-muted">
      {error && <p role="alert">{t(error)}</p>}
      {record && <fieldset disabled={busy} className="flex flex-wrap items-center gap-3">
        {!value.trim() && !saved && <span>{t("Please answer this question above. Save only answers that apply across jobs.")}</span>}
        {saved && saved !== value && <>
          <p className="w-full whitespace-pre-wrap break-words">{t("Previously confirmed")}: {saved}</p>
          <button type="button" className="text-brand-text underline disabled:opacity-50"
            disabled={(maxLength !== undefined && saved.length > maxLength) || (options && !options.includes(saved))}
            onClick={() => change("use")}>{t("Use this answer")}</button>
        </>}
        {record.incompatible && <span>{t("Saved answer does not fit this field.")}</span>}
        {saved && record.expires_at && <span>{t("Expires")}: {new Date(record.expires_at).toLocaleString()}</span>}
        {(value !== saved || record.legacy) && (!options || options.includes(value)) && validReusableAnswer(question, value) && (
          <>
            <label>{t("Expires (default: 90 days)")} <input type="datetime-local" value={expiry}
              onChange={e => setExpiry(e.target.value)} /></label>
            <button type="button" className="text-brand-text underline" onClick={() => change("save")}>
              {saved ? t("Replace saved answer") : t("Confirm and save locally for future applications")}
            </button>
          </>
        )}
        {(saved || record.incompatible) && <button type="button" className="underline" onClick={() => change("forget")}>{t("Forget saved answer")}</button>}
      </fieldset>}
    </div>
  );
}

function PendingGroup({ group, busy, submit }: {
  group: Group; busy: boolean; submit: (body: Record<string, unknown>) => void;
}) {
  const t = useT();
  const [selected, setSelected] = useState<string[]>([]);
  const [answer, setAnswer] = useState("");
  const [future, setFuture] = useState(false);
  const [expiry, setExpiry] = useState("");
  const first = group.items[0];
  return <fieldset disabled={busy} className="space-y-2 border-b py-3">
    <legend>{group.question}</legend>
    {group.items.map(item => <label key={item.id} className="block whitespace-pre-wrap break-words">
      <input type="checkbox" checked={selected.includes(item.id)}
        onChange={e => setSelected(e.target.checked ? [...selected, item.id] : selected.filter(id => id !== item.id))} />
      {" "}#{item.report_num} {item.company} — {item.role}: {item.question}
      {item.reason === "evidence_required" && <span> ({t("Missing verified evidence")})</span>}
      {item.reason === "profile_conflict" && <span> ({t("Saved answer conflicts with your profile")})</span>}
    </label>)}
    {first.options ? <select value={answer} aria-label={group.question} onChange={e => setAnswer(e.target.value)}>
      <option value="">{t("Select an answer")}</option>
      {first.options.map(o => <option key={o} value={o}>{o}</option>)}
    </select> : <textarea aria-label={group.question} className="w-full border p-2"
      maxLength={first.maxLength ?? undefined} value={answer} onChange={e => setAnswer(e.target.value)} />}
    {group.shareable && <label className="block">
      <input type="checkbox" checked={future} onChange={e => setFuture(e.target.checked)} />
      {" "}{t("Also allow reuse in future applications")}
    </label>}
    <label className="block">{t("Expires (default: 90 days)")} <input type="datetime-local" value={expiry}
      onChange={e => setExpiry(e.target.value)} /></label>
    <button type="button" className="underline disabled:opacity-50"
      disabled={!selected.length || !validReusableAnswer(group.question, answer)}
      onClick={() => submit({ action: "answer", selected, answer, scope: future ? "future" : selected.length > 1 ? "batch" : "once",
        expires_at: expiry ? new Date(expiry).toISOString() : undefined })}>{t("Confirm for selected jobs")}</button>
  </fieldset>;
}

/** Embedded by the automation overview; never silently selects another job. */
export function QuestionInbox({ onChange }: { onChange?: () => void }) {
  const t = useT();
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    setBusy(true);
    setError("");
    try { setInbox(await requestAnswer<Inbox>({ action: "pending" })); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  async function submit(body: Record<string, unknown>) {
    setBusy(true);
    try {
      await requestAnswer({ ...body, revision: inbox?.revision, confirmed: true });
      onChange?.();
      await reload();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }
  return <section className="space-y-3">
    <h2>{t("Application questions")}</h2>
    <button type="button" className="underline" disabled={busy} onClick={reload}>{t("Refresh")}</button>
    {error && <p role="alert">{t(error)}</p>}
    {inbox?.groups.map(g => <PendingGroup key={g.items.map(i => i.id).join(":")} group={g} busy={busy} submit={submit} />)}
    {inbox?.grants.map(g => <div key={g.id}>
      {g.question} · {g.scope} · {g.reports.map(n => `#${n}`).join(", ")} · {new Date(g.confirmed_at).toLocaleString()} – {new Date(g.expires_at).toLocaleString()}
      {" "}<button type="button" disabled={busy} className="underline"
        onClick={() => submit({ action: "revoke", id: g.id })}>{t("Revoke")}</button>
    </div>)}
  </section>;
}
