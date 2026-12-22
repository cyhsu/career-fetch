"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useT } from "@/components/i18n-provider";
import { translateStatus } from "@/lib/i18n";

type Choice = { num: number; date: string; company: string; role: string; status: string; actionable: boolean };
type Reply = {
  id: string; from: string; subject: string; excerpt: string;
  type: string; target: string | null; choices: Choice[]; suggestedNum: number | null;
};
type Review = { items: Reply[]; conflicts: number };
const endpoint = "/api/status/reply";

export default function RepliesPage() {
  const t = useT();
  const zh = t.locale === "zh-TW";
  const [review, setReview] = useState<Review | null>(null);
  const [revision, refresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const abort = new AbortController();
    fetch(endpoint, { signal: abort.signal, cache: "no-store" })
      .then(res => res.ok ? res.json() : Promise.reject())
      .then(data => { if (!abort.signal.aborted) setReview(data); })
      .catch(() => {
        if (!abort.signal.aborted) setError(zh ? "無法讀取本機回信或追蹤表，請檢查檔案。" : "Check the local reply and tracker files. They could not be read.");
      });
    return () => abort.abort();
  }, [revision, zh]);

  async function confirm(id: string, num: number) {
    setSaving(true);
    setMessage("");
    setError("");
    try {
      const res = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, num, confirm: true }),
      });
      if (!res.ok) throw new Error();
      setMessage(zh ? `已更新 #${num}。` : `Updated #${num}.`);
    } catch {
      setError(zh ? "無法確認更新結果。請先核對追蹤表和最新選項。" : "Could not confirm this change. Check the tracker and the latest choices before trying again.");
    } finally {
      setReview(null);
      refresh(v => v + 1);
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4 px-6 py-10">
      <h1 className="font-display text-2xl tracking-tight text-landing">{zh ? "核對回信" : "Review replies"}</h1>
      <p className="text-sm text-muted">
        {zh ? "顯示手動匯入及唯讀同步的本機副本。信件內容未經驗證。確認後才會更新一筆申請。" :
          "Local copies from manual import or read-only sync. Treat email text as unverified. Each confirmation updates one application."}
        {" "}<Link href="/tracking" className="underline">{zh ? "每日摘要與寄件核對" : "Daily briefing and sent mail"}</Link>
      </p>
      <p role="status">{message || (!review && !error ? (zh ? "讀取中…" : "Loading…") : "")}</p>
      {error && <p role="alert">{error}</p>}
      {!!review?.conflicts && <p role="alert">{zh ? "同一封信有不同內容，已略過。請核對匯入檔。" : "Conflicting copies were skipped. Check the imported messages."}</p>}
      {review?.items.length === 0 && (
        <p>{zh ? "目前沒有待核對的回信。請使用以下指令匯入：" : "No replies to review. Import one with:"} <code>node paste-reply.mjs</code></p>
      )}
      {review?.items.map(item => <ReplyCard key={item.id} item={item} busy={saving} confirm={confirm} />)}
    </div>
  );
}

function ReplyCard({ item, busy, confirm }: { item: Reply; busy: boolean; confirm: (id: string, num: number) => void }) {
  const t = useT();
  const zh = t.locale === "zh-TW";
  const [selected, select] = useState(item.suggestedNum);
  const { choices, target } = item;
  const status = (value: string) => translateStatus(t, value);
  const type = zh ? ({
    "Auto-confirmation": "收件通知", "Need Action": "需回覆", Noise: "非申請回信", Unknown: "待辨識",
  } as Record<string, string>)[item.type] ?? status(item.type) : item.type;
  const choice = choices.find(c => c.num === selected);
  return (
    <article className="space-y-3 rounded-xl border p-4 text-sm">
      <h2 className="font-medium break-words"><bdi>{item.subject || item.from}</bdi> · {type}</h2>
      <blockquote className="whitespace-pre-wrap break-words border-l-2 pl-3 text-muted">
        <bdi>{item.from}</bdi>{"\n"}<bdi>{item.excerpt}</bdi>
      </blockquote>
      {!target ? <p>{zh ? "不建議更新狀態。" : "No status change suggested."}</p> :
        !choices.length ? <p>{zh ? "找不到可核對的申請。" : "No matching application to review."}</p> : (
          <fieldset disabled={busy} className="space-y-2">
            <legend>{zh ? "請選擇一筆申請。無法辨認時，請勿確認。" : "Choose one application. If unsure, leave it unconfirmed."}</legend>
            {choices.map((c, index) => (
              <label className="flex items-start gap-2" key={`${c.num}-${index}`}>
                <input type="radio" name={item.id} checked={selected === c.num} onChange={() => select(c.num)}
                  disabled={!c.actionable} />
                <span className="break-words">#{c.num} · <bdi>{c.company} — {c.role}</bdi> · {c.date} · {status(c.status)} → {status(target)}</span>
              </label>
            ))}
            <button type="button" disabled={!choice} onClick={() => choice && confirm(item.id, choice.num)}
              className="rounded-md border px-3 py-2 font-medium text-brand-text disabled:opacity-50">
              {zh ? "確認更新" : "Confirm update"} {choice && `#${choice.num} → ${status(target)}`}
            </button>
          </fieldset>
        )}
    </article>
  );
}
