"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useT } from "@/components/i18n-provider";
import type { Experience, Preview, ResumeSource } from "@/lib/master-experiences";
import { experienceSaveBody } from "@/lib/experience-merge.mjs";

type Base = { content: string; exists: boolean };

async function preview(base: Base, files: ResumeSource[]): Promise<Preview> {
  const res = await fetch("/api/experiences", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ resume: base.content, files }),
  });
  if (!res.ok) throw new Error("Could not preview resumes. Check file sizes and try again.");
  return res.json();
}

function Entry({ item }: { item: Experience }) {
  return (
    <div className="min-w-0 flex-1 break-words">
      <div className="text-xs text-muted">{item.source}:{[item.line, ...item.factLines].join(", ")}</div>
      <strong>{item.label}</strong>
      <p className="text-xs text-brand-text">{item.skills.join(" · ")}</p>
      <div className="mt-2 whitespace-pre-wrap text-sm">{item.facts.join("\n")}</div>
    </div>
  );
}

export default function ExperiencesPage() {
  const t = useT();
  const [base, setBase] = useState<Base | null>(null);
  const [data, setData] = useState<Preview>({ current: [], proposals: [] });
  const [selected, setSelected] = useState<Experience[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let active = true;
    async function load() {
      const res = await fetch("/api/cv");
      if (!res.ok) throw new Error("Could not load resume.md.");
      const disk: Base = await res.json();
      const result = await preview(disk, []);
      if (active) {
        setBase(disk);
        setData(result);
      }
    }
    load().catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, []);

  async function inspect(files: File[]) {
    if (!base || !files.length) return;
    setBusy(true);
    setSaved(false);
    setError("");
    setSelected([]);
    setData({ current: data.current, proposals: [] });
    try {
      if (files.length > 20 || files.some(f => f.size > 200_000 || !/\.(md|txt)$/i.test(f.name))) {
        throw new Error("Choose up to 20 Markdown or text resumes, 200 KB each.");
      }
      const sources = await Promise.all(files.map(async f => ({ name: f.name, content: await f.text() })));
      setData(await preview(base, sources));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read resumes.");
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!base || !selected.length) return;
    setBusy(true);
    setError("");
    try {
      const body = experienceSaveBody(base, selected);
      if (!body) return;
      const next = { content: body.content, exists: true };
      const refreshed = await preview(next, []);
      const res = await fetch("/api/cv", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error((await res.json()).error);
      setBase(next);
      setData(refreshed);
      setSelected([]);
      setSaved(true);
      window.dispatchEvent(new CustomEvent("co-cv-saved"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save experiences.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-6 py-8">
      <header>
        <h1 className="font-display text-3xl text-landing">{t("Master experiences")}</h1>
        <p className="mt-2 text-sm text-muted">{t("Review experience → Explore jobs → Evaluate a posting → Tailor CV → Review and submit yourself.")}</p>
        <div className="mt-4 flex flex-wrap gap-4 text-sm text-brand-text">
          <Link href="/cv">{t("CV editor")}</Link>
          <Link href="/explore">{t("Explore")} →</Link>
          <Link href="/pipeline">{t("Pipeline")} →</Link>
        </div>
      </header>
      <section className="space-y-3 rounded-2xl border border-border bg-surface p-5">
        <h2 className="font-medium">{t("Compare previous resumes")}</h2>
        <p className="text-sm text-muted">{t("Choose up to 20 Markdown or text resumes, 200 KB each.")} {t("Use ## Work Experience or ## Projects, then ### for each role. For PDF or TeX, use the CV editor.")}</p>
        <input type="file" multiple accept=".md,.txt" aria-label={t("Compare previous resumes")}
          className="w-full text-sm file:mr-3 file:rounded-full file:bg-brand file:px-4 file:py-2 file:text-brand-foreground"
          disabled={!base || busy} onChange={event => {
            void inspect(Array.from(event.target.files ?? []));
            event.target.value = "";
          }} />
        {busy && <p role="status">{t("Loading…")}</p>}
        {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{t(error)}</p>}
        {saved && <p role="status" className="text-brand-text">{t("Saved to resume.md. Start a new scan to use these experiences.")}</p>}
        {data.proposals.map((file, i) => (
          <fieldset key={i} disabled={busy} className="space-y-3 border-t border-border py-3">
            <legend className="text-sm font-medium">{file.name}</legend>
            {!file.entries.length && <p>{t("No experience or project headings found.")}</p>}
            {file.entries.map(item => (
              <label key={item.line} className="flex items-start gap-3">
                <input className="mt-1" type="checkbox" disabled={item.duplicate} checked={selected.includes(item)}
                  onChange={e => setSelected(e.target.checked ? [...selected, item] : selected.filter(s => s !== item))} />
                <Entry item={item} />
                {item.duplicate && <span className="text-xs text-muted">{t("Duplicate")}</span>}
              </label>
            ))}
          </fieldset>
        ))}
        {data.proposals.length > 0 && (
          <>
            <p className="text-sm text-muted">{t("Only checked entries, including their source filenames and line numbers, are appended to resume.md. Check overlapping dates and claims before confirming.")}</p>
            <button disabled={busy || !selected.length} onClick={confirm} className="rounded-full bg-brand px-4 py-2 text-sm text-brand-foreground disabled:opacity-50">
              {t("Confirm and append ({n})", { n: selected.length })}
            </button>
          </>
        )}
      </section>
      {base && <section>
        <h2 className="mb-3 font-medium">{t("Current resume")} · {data.current.length}</h2>
        {!data.current.length && <p>{t("No experience or project headings found.")}</p>}
        {data.current.map(item => <article key={item.resumeLine} className="border-t border-border py-4"><Entry item={item} /></article>)}
      </section>}
    </div>
  );
}
