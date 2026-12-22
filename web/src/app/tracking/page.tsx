"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useT } from "@/components/i18n-provider";

type Role = { num: number; company: string; role: string };
type Sent = {
  id: string; at: string; address: string; subject: string; excerpt: string;
  choices: Role[]; suggestedNum: number | null;
};
type Briefing = {
  provider: "google" | "microsoft" | null; daily: string | null; lastSync: string | null; failed: boolean;
  today: string; inbox: number; tracked: number; replies: number; actionable: number; conflicts: number;
  followupsEnabled: boolean; approved: number; attention: number;
  appointments: { key: string; at: string; subject: string; num: number | null; company?: string; role?: string }[];
  drafts: (Role & { date: string; via: string | null; en: string; zh: string })[];
};
const sentUrl = "/api/followups/sent";
const button = "rounded-md border px-3 py-1.5 text-sm font-medium text-brand-text disabled:opacity-50";
const panel = "space-y-2 rounded-xl border p-4 text-sm break-words";

export default function TrackingPage() {
  const zh = useT().locale === "zh-TW";
  const [data, setData] = useState<Briefing | null>(null);
  const [sent, setSent] = useState<Sent[]>([]);
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [message, setMessage] = useState("");
  const date = (value: string) => new Date(value).toLocaleString(zh ? "zh-TW" : "en", { dateStyle: "medium", timeStyle: "short" });

  useEffect(() => {
    const changed = () => refresh(n => n + 1);
    window.addEventListener("tracking-changed", changed);
    return () => window.removeEventListener("tracking-changed", changed);
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    const options = { cache: "no-store", signal: abort.signal } as const;
    setData(null);
    setError(false);
    Promise.all([fetch("/api/tracking", options), fetch(sentUrl, options)])
      .then(([summary, mail]) => {
        if (!summary.ok || !mail.ok) throw new Error("read");
        return Promise.all([summary.json(), mail.json()]);
      })
      .then(([summary, mail]) => {
        if (!abort.signal.aborted) {
          setData(summary);
          setSent(mail.items);
        }
      })
      .catch(() => { if (!abort.signal.aborted) setError(true); });
    return () => abort.abort();
  }, [revision]);

  async function log(id: string, num: number) {
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch(sentUrl, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, num, confirm: true }),
      });
      if (!res.ok) throw new Error("log");
      setMessage(zh ? `已登記 #${num} 的追蹤信。` : `Logged the follow-up for #${num}.`);
    } catch {
      setMessage(zh ? "無法確認是否已登記，請先核對追蹤紀錄。" : "Could not confirm the log. Check follow-up history before retrying.");
    } finally {
      setBusy(false);
      refresh(n => n + 1);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-6 py-10">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-display text-2xl tracking-tight text-landing">{zh ? "每日摘要" : "Daily briefing"}{data && ` · ${data.today}`}</h1>
        <button className={button} disabled={busy} onClick={() => refresh(n => n + 1)}>{zh ? "重新讀取本機資料" : "Refresh local data"}</button>
      </header>
      {error ? <p role="alert">{zh ? "讀取失敗，請檢查追蹤表、回信和同步資料。" : "Check the tracker, replies and sync snapshot. The briefing could not be loaded."}</p>
        : <p role="status">{message || (!data && (zh ? "讀取中…" : "Loading…"))}</p>}
      {data && <>
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { value: data.inbox, label: zh ? "待評估" : "Inbox", href: "/pipeline" },
            { value: data.tracked, label: zh ? "已追蹤" : "Tracked", href: "/pipeline?tab=ALL" },
            { value: data.replies, label: zh ? "回信核對" : "Replies", href: "/replies" },
            ...(data.followupsEnabled ? [{ value: data.drafts.length, label: zh ? "追蹤信草稿" : "Drafts", href: "#drafts" }] : []),
          ].map(card => <Link key={card.label} href={card.href} className={`${panel} hover:border-current`}>
            <span className="block text-2xl tabular-nums">{card.value}</span>{card.label}
          </Link>)}
        </section>
        <Link href="/automation" className="block text-sm text-brand-text underline">
          {zh ? `自動化總覽 · ${data.approved} 份履歷已通過，${data.attention} 筆待處理` :
            `Automation · ${data.approved} approved CVs, ${data.attention} need attention`}
        </Link>
        <section className={panel}>
          <h2 className="font-medium">{zh ? "郵件與行事曆 · 唯讀" : "Mail and calendar · Read only"}</h2>
          {data.provider ? <p>{data.provider === "google" ? "Google" : "Microsoft"} · {data.daily
            ? (zh ? `每日 ${data.daily}` : `Daily ${data.daily}`)
            : (zh ? "手動同步" : "Manual sync")} · {data.lastSync
              ? `${zh ? "上次同步" : "Last sync"} ${date(data.lastSync)}` : (zh ? "尚未同步" : "Not synced yet")}</p>
            : <p>{zh ? "尚未設定帳號。此頁只讀取本機資料，不會登入信箱。" : "No account configured. This page only reads local data and never signs in."}</p>}
          {data.failed && <p role="alert">{zh ? "同步失敗，目前保留上次結果。請確認帳號、權限與連線。" : "Sync failed. Showing the last snapshot. Check account, permissions and connectivity."}</p>}
          <Link className="block text-brand-text underline" href="/replies">
            {zh ? `核對回信 · ${data.actionable} 筆可更新，${data.conflicts} 筆衝突` : `Review replies · ${data.actionable} actionable, ${data.conflicts} conflicting`}
          </Link>
        </section>
        <section className="space-y-3">
          <h2 className="font-medium">{zh ? "未來 14 天的面試" : "Interviews in the next 14 days"} · {data.appointments.length}</h2>
          {data.appointments.map(event => <article key={event.key} className={panel}>
            <time dateTime={event.at}>{date(event.at)}</time>
            <p><bdi>{event.subject}</bdi></p>
            {event.num ? <Link href={`/pipeline/${event.num}`} className="text-brand-text underline">
              #{event.num} · {event.company} — {event.role}
            </Link> : <p>{zh ? "無法確定職缺，請核對邀請。" : "Check the invitation; no unique match."}</p>}
            <p className="text-muted">{zh ? "準備：複習職缺需求、兩個可驗證的經歷與想問面試官的問題。" :
              "Prepare: review the role, two evidence-backed examples and your questions for the interviewer."}</p>
          </article>)}
        </section>
        {data.followupsEnabled && <>
          <section className="space-y-3">
            <h2 className="font-medium">{zh ? "待核對寄件" : "Sent mail to review"} · {sent.length}</h2>
            {sent.map(item => <form key={item.id} className={panel} onSubmit={e => {
              e.preventDefault();
              void log(item.id, Number(new FormData(e.currentTarget).get("num")));
            }}>
              <p>{date(item.at)} · <bdi>{item.address}</bdi></p>
              <p><bdi>{item.subject}</bdi></p>
              <blockquote className="text-muted"><bdi>{item.excerpt}</bdi></blockquote>
              <fieldset disabled={busy}>
                <legend>{zh ? "只有確實寄出的追蹤信才應登記。請選擇職缺：" : "Only log an actual follow-up. Select the application:"}</legend>
                {item.choices.map(choice => <label key={choice.num} className="block py-1">
                  <input type="radio" name="num" required value={choice.num} defaultChecked={choice.num === item.suggestedNum} />
                  {" "}#{choice.num} · {choice.company} — {choice.role}
                </label>)}
              </fieldset>
              <button className={button} disabled={busy || !item.choices.length}>{zh ? "確認登記，不寄信" : "Confirm log, not send"}</button>
            </form>)}
          </section>
          <section id="drafts" className="space-y-3">
            <h2 className="font-medium">{zh ? "到期追蹤信草稿" : "Due follow-up drafts"}</h2>
            <p className="text-sm text-muted">{zh ? "請先核對最新回信和寄件。以下為本機範本，不會自動寄出。" : "Check recent replies and sent mail first. Local templates only; nothing is sent."}</p>
            {data.drafts.map(item => <details className={panel} key={item.num}>
              <summary className="cursor-pointer">{item.date} · #{item.num} · {item.company} — {item.role}</summary>
              {item.via && <p>{zh ? "聯絡仲介" : "Contact agency"}: {item.via}</p>}
              <p className="select-all whitespace-pre-wrap">{zh ? item.zh : item.en}</p>
            </details>)}
            <Link href="/followups" className="block text-sm text-brand-text underline">{zh ? "查看提醒與聯絡紀錄" : "Open follow-ups and history"}</Link>
          </section>
        </>}
      </>}
    </div>
  );
}
