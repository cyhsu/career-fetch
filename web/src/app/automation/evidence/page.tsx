"use client";

import { useEffect, useState } from "react";
import { useLocale } from "@/components/i18n-provider";

const copy = {
  en: {
    title: "Check story evidence",
    intro: "Review each statement before using this story in a CV or an application answer. Your choice applies to the entire story and stays in the story bank, not the shared answer library.",
    confirm: "Confirm as stated",
    correct: "Provide the correct figures",
    narrative: "Keep as narrative only",
    unknown: "I don’t know",
    warning: "“I don’t know” permanently excludes this story’s claims and stops future prompts.",
    duplicates: "This choice also applies to identical copies at lines:",
    edit: "Change only the numbers. Check the other statements too before saving.",
    check_failed: "The source check did not verify any usable results. Check resume.md and the story bank, then reload. You can still exclude a story.",
    invalid_story: "Some stories have invalid formatting. Check the story bank against templates/story-bank.template.md. Unreadable entries cannot be approved.",
    unavailable: "Cannot access the story bank. Reload to check its current state.",
    invalid_decision: "Enter a different figure, keeping the wording and units unchanged.",
    stale_evidence: "The story bank changed. Reload before making another choice.",
    empty: "No stories awaiting confirmation.",
    reload: "Reload", loading: "Loading…", save: "Save choice", saved: "Choice saved in the story bank.",
  },
  "zh-TW": {
    title: "核對故事來源",
    intro: "把故事用於履歷或申請回答前，請逐項核對。選擇適用於整則故事，只存回故事庫，不會加入共用問答庫。",
    confirm: "確認原說法",
    correct: "提供正確數字",
    narrative: "只保留敘述",
    unknown: "我不知道",
    warning: "選擇「我不知道」後，這則故事永久只作敘述參考，不會再詢問。",
    duplicates: "這項選擇也會套用至以下行號的相同故事：",
    edit: "只修改數字。儲存前也請確認其他敘述無誤。",
    check_failed: "來源查核未取得可用結果。請檢查 resume.md 和故事庫後重新載入。仍可選擇排除故事。",
    invalid_story: "部分故事格式不符。請對照 templates/story-bank.template.md 檢查故事庫。無法讀取的故事不能核准。",
    unavailable: "無法存取故事庫。請重新載入，核對最新內容。",
    invalid_decision: "請輸入不同的正確數字，保留原文與單位。",
    stale_evidence: "故事庫已變更。請重新載入後再選擇。",
    empty: "沒有待確認的故事。",
    reload: "重新載入", loading: "載入中…", save: "儲存選擇", saved: "已將選擇存回故事庫。",
  },
};
const endpoint = "/api/automation/evidence";
const outcomes = ["confirm", "correct", "narrative", "unknown"] as const;
type Outcome = typeof outcomes[number];
type Story = {
  id: string; title: string; source: string; line: number; alsoAt: number[]; origin: string; checked: boolean;
  assertions: { line: number; field: string; text: string }[];
};
type Queue = { pending: Story[]; error: "invalid_story" | "check_failed" | null };
type Failure = "unavailable" | "stale_evidence" | "check_failed" | "invalid_decision";

function StoryCard({ story, disabled, onSave }: {
  story: Story; disabled: boolean; onSave: (id: string, choice: Outcome, corrections?: string[]) => void;
}) {
  const t = copy[useLocale().locale];
  const [choice, select] = useState<Outcome>();
  const [values, setValues] = useState(story.assertions.map(a => a.text));
  const changed = values.some((v, i) => v !== story.assertions[i].text);
  return (
    <fieldset disabled={disabled} className="space-y-4 rounded-2xl border border-border bg-surface p-5 break-words">
      <legend className="px-2 font-medium">{story.title}</legend>
      <p className="text-xs text-muted">{story.source}:{story.line} {story.origin}</p>
      {story.alsoAt.length > 0 && <p className="text-sm">{t.duplicates} {story.alsoAt.join(", ")}</p>}
      {story.assertions.map(a => (
        <blockquote key={a.line} className="border-l-2 border-border pl-3">
          <span className="text-xs text-muted">{a.field} · {a.line}</span>
          <p className="whitespace-pre-wrap">{a.text}</p>
        </blockquote>
      ))}
      <div className="grid gap-3 sm:grid-cols-2">
        {outcomes.map(o => (
          <label key={o} className="flex items-center gap-2">
            <input type="radio" name={story.id} value={o} checked={choice === o}
              disabled={!story.checked && (o === "confirm" || o === "correct")} onChange={() => select(o)} />
            {t[o]}
          </label>
        ))}
      </div>
      <p className="text-sm text-muted">{t.warning}</p>
      {choice === "correct" && <>
        <p className="text-sm">{t.edit}</p>
        {story.assertions.map((a, i) => /\p{Nd}/u.test(a.text) &&
          <label key={a.line} className="block text-sm">{a.field} · {a.line}
            <textarea className="mt-1 w-full rounded border border-border p-2" value={values[i]}
              onChange={e => setValues(values.map((v, j) => j === i ? e.target.value : v))} />
          </label>)}
      </>}
      <button type="button" disabled={!choice || (choice === "correct" && !changed)}
        className="rounded-full bg-brand px-4 py-2 text-brand-foreground disabled:opacity-50"
        onClick={() => choice && onSave(story.id, choice, choice === "correct" ? values : undefined)}>
        {t.save}
      </button>
    </fieldset>
  );
}

export default function EvidencePage() {
  const t = copy[useLocale().locale];
  const [queue, setQueue] = useState<Queue>();
  const [failure, setFailure] = useState<Failure>();
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [revision, reload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint, { cache: "no-store", signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!controller.signal.aborted) setQueue(data);
    }).catch(() => { if (!controller.signal.aborted) setFailure("unavailable"); });
    return () => controller.abort();
  }, [revision]);

  function refresh() {
    setQueue(undefined);
    setFailure(undefined);
    reload(r => r + 1);
  }

  async function save(id: string, outcome: Outcome, corrections?: string[]) {
    setSaving(true);
    setSaved(false);
    setFailure(undefined);
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmed: true, id, outcome, corrections }),
      });
      if (!response.ok) {
        const { error } = await response.json();
        setFailure(["invalid_decision", "stale_evidence", "check_failed"].includes(error) ? error : "unavailable");
        return;
      }
      setSaved(true);
      refresh();
    } catch { setFailure("unavailable"); }
    finally { setSaving(false); }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6 px-6 py-8">
      <h1 className="font-display text-3xl text-landing">{t.title}</h1>
      <p>{t.intro}</p>
      <button type="button" className="text-brand-text" disabled={saving} onClick={refresh}>{t.reload}</button>
      {failure && <p role="alert">{t[failure]}</p>}
      {queue?.error && <p role="alert">{t[queue.error]}</p>}
      {saved && <p role="status">{t.saved}</p>}
      {!queue && !failure && <p role="status">{t.loading}</p>}
      {queue && !queue.error && !queue.pending.length && <p>{t.empty}</p>}
      {queue?.pending.map(story => (
        <StoryCard key={story.id} story={story} onSave={save} disabled={saving || (!!failure && failure !== "invalid_decision")} />
      ))}
    </div>
  );
}
