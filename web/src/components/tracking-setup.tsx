"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { useT } from "@/components/i18n-provider";

type Settings = {
  available: true; session: string; revision: string; provider: "google" | "microsoft" | null;
  accountHint: string | null; daily: string | null; webSchedule: boolean; lastSync: string | null; failed: boolean;
};
const endpoint = "/api/tracking/setup";
const skipKey = "career-fetch:tracking-later";
const button = "rounded-md border px-3 py-2 font-medium disabled:opacity-50";
const field = "mt-1 block w-full rounded-md border bg-background px-3 py-2 text-foreground";

export function TrackingSetup({ autoOffer }: { autoOffer: boolean }) {
  const zh = useT().locale === "zh-TW";
  const managing = usePathname() === "/tracking";
  const [settings, setSettings] = useState<Settings | null>(null);
  const [open, setOpen] = useState(false);
  const [daily, setDaily] = useState(false);
  const [busy, setBusy] = useState(false);
  const [remove, setRemove] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [unavailable, setUnavailable] = useState(false);
  const [done, setDone] = useState("");
  const dismissedSession = useRef<string | null>(null);

  useEffect(() => {
    if (!autoOffer && !managing) return;
    const abort = new AbortController();
    fetch(endpoint, { cache: "no-store", signal: abort.signal })
      .then(res => res.ok ? res.json() : Promise.reject())
      .then((data: Settings | { available: false }) => {
        if (abort.signal.aborted) return;
        setUnavailable(!data.available);
        if (!data.available) { setSettings(null); return; }
        setSettings(data);
        setDaily(Boolean(data.daily));
        let skipped = dismissedSession.current === data.session;
        if (!skipped && !data.provider && autoOffer) {
          try { skipped = localStorage.getItem(skipKey) === data.session; }
          catch { setError("storage"); }
        }
        setOpen(!data.provider && autoOffer && !skipped);
        setRemove(false);
        setDone("");
      })
      .catch(() => { if (!abort.signal.aborted) setError("read"); });
    return () => abort.abort();
  }, [autoOffer, managing, reload]);

  function later() {
    if (settings && !settings.provider) {
      dismissedSession.current = settings.session;
      try { localStorage.setItem(skipKey, settings.session); }
      catch { setError("storage"); }
    }
    setRemove(false);
    setOpen(false);
    setDone("");
  }

  async function update(action: "configure" | "sync" | "disconnect", form?: FormData) {
    if (!settings || busy) return;
    setBusy(true);
    setError("");
    setDone("");
    try {
      const res = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action, confirm: true, session: settings.session, revision: settings.revision,
          ...(form && {
            provider: settings.provider ?? form.get("provider"), account: String(form.get("account") ?? "").trim(),
            daily: daily ? form.get("time") : null,
          }),
        }),
      });
      if (!res.ok) {
        setError(res.status === 409 ? "stale" : action);
        if (action === "sync") window.dispatchEvent(new Event("tracking-changed"));
        return;
      }
      const next: Settings = await res.json();
      setSettings(next);
      setDaily(Boolean(next.daily));
      setRemove(false);
      setDone(action);
      window.dispatchEvent(new Event("tracking-changed"));
    } catch {
      setError("read");
    } finally {
      setBusy(false);
    }
  }

  if (unavailable) return managing ? <p className="p-4 text-sm">
    {zh ? "請使用僅限本機的 Web 啟動器管理同步。" : "Use the loopback-only Web launcher to manage sync."}
  </p> : null;
  if (!open && !error && (!managing || !settings)) return null;
  const connected = settings?.provider;
  return <aside className="mx-auto mt-4 max-w-4xl space-y-3 rounded-xl border border-border bg-surface p-4 text-sm print:hidden">
    {!open && managing && <button type="button" className={button} onClick={() => setOpen(true)}>
      {zh ? "設定帳號與同步時間" : "Manage account and sync time"}
    </button>}
    {open && settings && <>
      <h2 className="font-display text-xl text-landing">{connected
        ? (zh ? "求職追蹤設定" : "Application tracking settings")
        : (zh ? "要同步求職郵件與面試行程嗎？" : "Sync job mail and interview events?")}</h2>
      <p className="text-muted">{zh
        ? "選用功能。唯讀匯入近 7 天標記 CareerFetch 的收件與寄件，以及未來 14 天的面試。摘要保存在本機，不會寄信、投遞或自動改狀態。"
        : "Optional. Read only: 7 days of CareerFetch-tagged inbox and sent messages plus upcoming interviews within 14 days. Local copies only. No sending, applying or automatic status changes."}</p>
      <form key={settings.revision} onSubmit={e => { e.preventDefault(); void update("configure", new FormData(e.currentTarget)); }}>
        <fieldset disabled={busy} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label>{zh ? "服務" : "Provider"}
              <select className={field} name="provider" required disabled={!!connected} defaultValue={connected ?? ""}>
                <option value="" disabled>{zh ? "請選擇" : "Select a provider"}</option>
                <option value="google">Gmail + Google Calendar</option>
                <option value="microsoft">Outlook + Microsoft Calendar</option>
              </select>
            </label>
            <label>{zh ? "登入帳號（Email）" : "Sign-in email"}
              {connected ? <span className={field}>{settings.accountHint}</span> :
                <input className={field} name="account" type="email" autoComplete="email" required maxLength={254} placeholder="name@example.com" />}
            </label>
            <label>{zh ? "同步與桌面提醒" : "Sync and desktop notification"}
              <select className={field} value={daily ? "daily" : "manual"} onChange={e => setDaily(e.target.value === "daily")}>
                <option value="manual">{zh ? "只手動同步" : "Manual sync only"}</option>
                <option value="daily">{zh ? "每天一次" : "Once a day"}</option>
              </select>
            </label>
            {daily && <label>{zh ? "本機時間" : "Server local time"}
              <input type="time" className={field} name="time" required defaultValue={settings.daily ?? "08:30"} />
            </label>}
          </div>
          {daily && <p>{zh ? "Web 服務啟動期間每 5 分鐘檢查一次。若已過設定時間，會在下一次檢查同步。" :
            "While the Web server runs, it checks every 5 minutes. If already due, it will sync at the next check."}</p>}
          <p className="text-muted">{zh
            ? "需先由你本人在 Google Workspace CLI 或 Microsoft Graph PowerShell 完成唯讀授權。網站不收取密碼或權杖。"
            : "Authorize read-only access separately in Google Workspace CLI or Microsoft Graph PowerShell. This site never asks for passwords or tokens."}</p>
          <div className="flex flex-wrap gap-2">
            <button className="rounded-md bg-brand px-3 py-2 font-medium text-brand-foreground" type="submit">
              {daily ? (zh ? "儲存並啟用每日同步" : "Save and enable daily sync") : (zh ? "儲存設定，不啟用排程" : "Save without scheduling")}
            </button>
            <button type="button" className={button} onClick={later}>{connected ? (zh ? "關閉" : "Close") : (zh ? "之後再說" : "Not now")}</button>
          </div>
        </fieldset>
      </form>
      {connected && <div className="space-y-2">
        <p>{settings.lastSync ? `${zh ? "上次成功同步" : "Last successful sync"}：${new Date(settings.lastSync).toLocaleString()}` :
          (zh ? "已儲存設定，尚未驗證連線。" : "Settings saved. Connection not verified.")}</p>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" disabled={busy} className={button} onClick={() => void update("sync")}>{zh ? "唯讀同步一次" : "Sync once (read only)"}</button>
          <Link className="underline" href="/tracking">{zh ? "查看每日摘要" : "Daily briefing"}</Link>
          <button type="button" disabled={busy} className={button} onClick={() => setRemove(!remove)}>{zh ? "中斷連接" : "Disconnect"}</button>
        </div>
        {remove && <button className={button} disabled={busy} onClick={() => void update("disconnect")}>
          {zh ? "確認停止同步並清除本機副本，保留求職紀錄" : "Confirm stop and clear cached mail and events; keep tracker history"}
        </button>}
      </div>}
      <p role="status">{busy ? (zh ? "處理中…" : "Working…") : done === "disconnect" ? (zh ? "已清除設定與同步副本。" : "Settings and snapshot cleared.") :
        done === "configure" ? (zh ? "設定已儲存。" : "Settings saved.") : done === "sync" ? (zh ? "同步完成。" : "Sync complete.") : ""}</p>
    </>}
    {error && <div role="alert" className="space-x-2">
      {error === "sync" ? (zh ? "同步失敗。請確認個人設定、唯讀授權、帳號和連線。" : "Sync failed. Check onboarding, authorization, account and connectivity.") :
        error === "configure" ? (zh ? "無法儲存，請確認帳號和時間。" : "Cannot save. Check the account and time.") :
        error === "storage" ? (zh ? "瀏覽器無法記住略過選擇。" : "Browser could not remember this choice.") :
        (zh ? "設定已變更或無法讀取，請重新確認。" : "Settings changed or unavailable. Review again.")}
      <button className="underline" onClick={() => { setError(""); setReload(n => n + 1); }}>{zh ? "重新讀取" : "Reload settings"}</button>
    </div>}
  </aside>;
}
