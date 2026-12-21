"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { QuestionInbox } from "@/components/answers/reusable-answer";
import { PageFrame } from "@/components/page-frame";
import { useT } from "@/components/i18n-provider";

type Action = "pause" | "resume" | "cancel" | "override";
type Continuation = "continue_cv" | "reopen_form";
type Job = {
  job_id: string; revision: number; status: string; step: string; version: string;
  report_num: number; has_report: boolean; score: number | null; approved_at: string | null;
  actions: Action[]; continuation: Continuation | null; error: string | null;
  metrics: { step: string; ms: number; calls: number; cost_usd: number | null; unpriced: number }[];
};
type Posting = { title: string; company: string };
type Ranked = Posting & { score: number | null; basis: "skills" | "title" | null; firstSeen: string | null };
type SelectionReceipt = {
  at: string; limit: number; constraint: "round_limit" | "daily_limit";
  totals: { selected: number; deferred: number; blocked: number };
  selected: Ranked[]; deferred: Ranked[]; blocked: (Posting & { reason: string })[];
};
type Overview = { jobs: Job[]; reminders: { id: string; job_id: string; reason: string }[]; selection?: SelectionReceipt };
type Command = { action: Action; job_id: string; revision: number; version: string; reason?: string }
  | { action: "continue_cv"; job_id: string; revision: number; version: string; accept_costs: true }
  | { action: "reopen_form"; job_id: string; revision: number; version: string; confirm_reopen: true }
  | { action: "rehearse" };

const endpoint = "/api/automation/overview";
const pollMs = 5000;
const button = "rounded-lg border px-3 py-1.5 text-sm font-medium hover:bg-foreground/5 disabled:opacity-50";
const link = "text-brand-text underline-offset-4 hover:underline";
const blockedLabels: Record<string, string> = {
  invalid_url: "Invalid posting link", duplicate: "Duplicate", seen: "Duplicate", blacklisted: "Excluded employer",
  title: "Title filter", location: "Location filter", requirements: "Requirements not met",
  agency_confirmation: "Agency listing needs confirmation", conditions_pending: "Conditions pending",
  compensation: "Below pay target", country_eligibility: "Country eligibility filter", visa: "Visa filter",
  content: "Job description filter", experience: "Experience filter", unidentified: "Employer unknown",
  unconfirmed: "Posting unconfirmed", unscorable: "No free match score", closed: "Posting closed",
  pending: "Verification pending", stale: "No longer on employer board",
  guard_failed: "Posting check failed", jd_unavailable: "Job description unavailable",
};
const labels: Record<string, string> = {
  needs_input: "Waiting for your input", needs_check: "Needs checking", running: "Running",
  paused: "Paused", queued: "Queued", ready: "Ready for review", cancelled: "Cancelled",
  evaluate: "Evaluation", track: "Tracker", cv: "Resume", review: "CV review", form: "Application form",
  pause: "Pause", resume: "Resume work", cancel: "Cancel job", override: "Continue manually",
  low_fit: "Applying is not recommended.", worker_failed: "Worker failed.", timed_out: "Timed out.",
  rate_limited: "Usage limit reached.", outcome_unknown: "Model result unknown. Check before retrying.",
  invalid_job: "Invalid job record.", inputs_changed: "Source data changed.",
  artifact_unverified: "Could not verify the saved files.", report_missing: "Report missing.",
  report_changed: "Report changed.", pdf_missing: "PDF missing.", render_unverified: "PDF checks incomplete.",
  review_unverified: "CV review not approved.", form_unverified: "Form checks incomplete.",
  review_disabled: "Enable Web CV review in modes/_custom.md before continuing.",
  review_unavailable: "CV review unavailable. Check Claude Code before continuing.",
  review_budget_denied: "CV review paused. Check your budget and plan limits.",
  "review-disabled": "Enable Web CV review in modes/_custom.md before continuing.",
  "setup-required": "Check your profile, Claude Code sign-in and billing settings.",
  "posting-unconfirmed": "Could not verify the same live employer posting and job description.",
  "inputs-changed": "Source data changed.",
  "not-ready": "Check the report, permissions and budget before continuing.",
  "cv-stopped": "CV work stopped. Check the job and budget before retrying.",
  "answers-required": "Review the original questions and confirm your answers first.",
  "browser-required": "Browser unavailable. Paste the questions or share a screenshot.",
  "form-stopped": "Could not reopen the form for review. Nothing was submitted.",
};

export default function AutomationPage() {
  const t = useT();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [continuing, setContinuing] = useState(false);
  const [showQuestions, setShowQuestions] = useState(false);
  const questions = useRef<HTMLDetailsElement>(null);
  const [message, setMessage] = useState("");
  const pending = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    try {
      const res = await fetch(endpoint, { cache: "no-store", signal: request.signal });
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (!request.signal.aborted) {
        setOverview(data);
        setUnavailable(false);
      }
    } catch {
      if (!request.signal.aborted) setUnavailable(true);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(load, pollMs);
    window.addEventListener("focus", load);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", load);
      pending.current?.abort();
    };
  }, [load]);

  async function act(command: Command) {
    const manual = command.action === "continue_cv" || command.action === "reopen_form";
    const setPending = manual ? setContinuing : setBusy;
    setPending(true);
    setMessage(manual ? t("Rechecking the posting and job…") : "");
    try {
      const response = await fetch(manual ? "/api/automation/continue" : endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command),
      });
      const result = await response.json();
      if (result.error === "specific-reason-required") {
        setMessage(t("Give a specific reason for this posting, not just a confirmation."));
      } else if (response.status === 409) {
        setMessage(t("This job changed. Review its latest details first."));
      } else if (manual && response.status === 422 && labels[result.error]) {
        setMessage(t(labels[result.error]));
      } else if (!response.ok) throw new Error();
      else if (command.action === "continue_cv") setMessage(t("CV review passed. Nothing was submitted."));
      else if (command.action === "reopen_form") setMessage(t("Review the form in the browser. Nothing was submitted."));
      else if (command.action === "rehearse") {
        if (result.status !== "ok") throw new Error();
        setMessage(t("Rehearsal complete: {calls} simulated calls, {reports} reports, {merged} merged.", result));
      } else setMessage(t("Saved locally."));
    } catch {
      setMessage(t("Could not confirm the result. Check the latest records before retrying."));
    } finally {
      await load();
      setPending(false);
    }
  }

  return (
    <PageFrame className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl text-landing">{t("Automation")}</h1>
          <p className="text-sm text-muted">{t("Local jobs · Updates every {seconds} seconds", { seconds: pollMs / 1000 })}</p>
        </div>
        <button className={button} disabled={busy} onClick={() => act({ action: "rehearse" })}>
          {t("Run offline rehearsal")}
        </button>
      </header>
      <p className="text-sm text-muted">{t("Rehearsals use fictional data and no real AI. Nothing is submitted.")}</p>
      <a className={`${link} text-sm`} href="/automation/evidence">{t("Confirm story sources")}</a>
      <details id="questions" ref={questions} className="scroll-mt-20 space-y-3 rounded-xl border p-4 text-sm"
        onToggle={event => { if (event.currentTarget.open) setShowQuestions(true); }}>
        <summary className="cursor-pointer font-medium text-brand-text">{t("Original questions")}</summary>
        {showQuestions && <QuestionInbox onChange={load} />}
      </details>
      <p role="status" className="text-sm">{message || (!overview && !unavailable ? t("Loading jobs…") : "")}</p>
      {unavailable && <p role="alert">{t("Could not refresh jobs. Check the local automation records.")}</p>}
      {overview && (
        <>
          {overview.reminders.length > 0 && (
            <section className="rounded-xl border p-4">
              <h2 className="mb-2 font-medium">{t("Needs attention")}</h2>
              <ul className="space-y-1 text-sm">
                {overview.reminders.map(({ id, job_id, reason }) => (
                  <li key={id} className="break-all">
                    <a className={link} href={`#job-${job_id}`}>{job_id} · {t(labels[reason])}</a>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {overview.selection && <Selection receipt={overview.selection} />}
          {!overview.jobs.length && <p>{t("No automation jobs yet.")}</p>}
          {overview.jobs.map(job => (
            <JobCard key={job.version} job={job} disabled={busy || unavailable} continuing={continuing} act={act}
              openQuestions={() => { if (questions.current) questions.current.open = true; }} />
          ))}
        </>
      )}
    </PageFrame>
  );
}

function Selection({ receipt }: { receipt: SelectionReceipt }) {
  const t = useT();
  const { at, limit, constraint, totals, selected, deferred, blocked } = receipt;
  const name = ({ title, company }: Posting) => `${title || t("Unknown title")} · ${company || t("Employer unknown")}`;
  const overflow = (total: number, shown: number) => total > shown &&
    <p className="text-muted">{t("Showing the first {n}.", { n: shown })}</p>;
  const ranking = (rows: Ranked[], total: number, start: number) => (
    <>
      <ol start={start} className="list-decimal space-y-1 pl-9 tabular-nums">
        {rows.map((row, index) => (
          <li className="break-words" key={index}>
            {name(row)}
            <span className="text-muted">
              {row.score !== null && ` · ${row.score}/100`}
              {row.basis && ` · ${row.basis === "skills" ? t("Skill evidence") : t("Title only")}`}
              {row.firstSeen && ` · ${t("First seen: {date}", { date: row.firstSeen })}`}
            </span>
          </li>
        ))}
      </ol>
      {overflow(total, rows.length)}
    </>
  );
  return (
    <section className="space-y-2 rounded-xl border p-4 text-sm">
      <h2 className="text-base font-medium">{t("Latest scheduled ranking")} · {new Date(at).toLocaleString(t.locale)}</h2>
      <p>{constraint === "round_limit" ? t("Remaining round limit: {n}", { n: limit })
        : t("Remaining daily limit: {n}", { n: limit })}</p>
      <p className="text-muted">{t("Highest free match first. Ties favor skill evidence, then earlier discovery, then posting ID. This is not a five-point evaluation.")}</p>
      <h3 className="font-medium">{t("Selected for evaluation: {n}", { n: totals.selected })}</h3>
      {ranking(selected, totals.selected, 1)}
      {deferred.length > 0 && (
        <details>
          <summary className="cursor-pointer text-brand-text">{t("Deferred by the limit: {n}", { n: totals.deferred })}</summary>
          {ranking(deferred, totals.deferred, totals.selected + 1)}
        </details>
      )}
      {blocked.length > 0 && (
        <details>
          <summary className="cursor-pointer text-brand-text">{t("Not ranked: {n}", { n: totals.blocked })}</summary>
          <ul className="list-disc space-y-1 pl-6">
            {blocked.map((row, index) => (
              <li key={index} className="break-words">{name(row)} · {t(blockedLabels[row.reason])}</li>
            ))}
          </ul>
          {overflow(totals.blocked, blocked.length)}
        </details>
      )}
    </section>
  );
}

function JobCard({ job, disabled, continuing, act, openQuestions }: {
  job: Job; disabled: boolean; continuing: boolean; act: (command: Command) => void; openQuestions: () => void;
}) {
  const t = useT();
  const { job_id, version, revision, status, score, approved_at } = job;
  const [reason, setReason] = useState("");
  const command = { job_id, revision, version };
  const cost = (usd: number) => usd.toLocaleString(t.locale, {
    style: "currency", currency: "USD", currencyDisplay: "code", maximumSignificantDigits: 6,
  });
  return (
    <article className="scroll-mt-20 space-y-3 rounded-xl border p-4 text-sm" id={`job-${job_id}`}>
      <div className="flex flex-wrap justify-between gap-2">
        <h2 className="break-all font-medium">{t("Job {id}", { id: job_id })} {score !== null && `· ${score}/5`}</h2>
        <span>{t(labels[status])} · {t(labels[job.step])}</span>
      </div>
      {job.error && <p>{t(labels[job.error])}</p>}
      {score !== null && score < 4 && (
        <div className="space-y-2">
          <p className="font-semibold">{t("Applying is not recommended.")}</p>
          {approved_at && <p>{t("Manual exception recorded: {at}", { at: new Date(approved_at).toLocaleString(t.locale) })}</p>}
          {job.actions.includes("override") && (
            <details>
              <summary className="cursor-pointer text-brand-text">{t("Continue manually")}</summary>
              <p className="my-2 text-muted">{t("Only this posting version. No paid schedule, automatic answers or skipped checks.")}</p>
              <label className="block">
                {t("Why is this posting worth pursuing despite its score?")}
                <textarea value={reason} onChange={event => setReason(event.target.value)} maxLength={500}
                  className="my-2 block w-full rounded-lg border bg-transparent p-2" />
              </label>
              <button className={button} disabled={disabled || !reason.trim()}
                onClick={() => act({ ...command, action: "override", reason })}>{t("Save manual exception")}</button>
            </details>
          )}
        </div>
      )}
      {job.metrics.length > 0 && (
        <ul className="space-y-1 text-muted tabular-nums">
          {job.metrics.map(row => (
            <li key={row.step}>{t(labels[row.step])} · {t("{ms} ms · Model calls: {calls}", { ms: row.ms, calls: row.calls })}
              {row.cost_usd !== null && ` · ${cost(row.cost_usd)}`}
              {row.unpriced > 0 && ` · ${t("Unknown cost for {n} calls", { n: row.unpriced })}`}</li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {job.has_report && (
          <a className={link} href={`${endpoint}?${new URLSearchParams({ job_id, version })}`}>
            {t("Open report #{n}", { n: job.report_num })}
          </a>
        )}
        {status === "needs_input" && job.step === "form" &&
          <a className={link} href="#questions" onClick={openQuestions}>{t("Original questions")}</a>
        }
        {job.continuation === "continue_cv" && (
          <button className={button} disabled={disabled || continuing} onClick={() => {
            if (window.confirm(t("Continue CV work for report #{n} only? I accept Claude Code charges for generation if needed, up to three reviews and two revisions. No schedule or form changes.", { n: job.report_num }))) {
              act({ ...command, action: "continue_cv", accept_costs: true });
            }
          }}>{job.step === "review" ? t("Continue CV review (paid)") : t("Generate and review CV (paid)")}</button>
        )}
        {job.continuation === "reopen_form" && (
          <button className={button} disabled={disabled || continuing} onClick={() => {
            if (window.confirm(t("Reopen the employer form for report #{n} with your saved answers and reviewed CV? No paid drafts or submission.", { n: job.report_num }))) {
              act({ ...command, action: "reopen_form", confirm_reopen: true });
            }
          }}>{t("Reopen form for review")}</button>
        )}
        {job.actions.map(action => action !== "override" && (
          <button key={action} className={button} disabled={disabled} onClick={() => {
            if (action !== "cancel" || window.confirm(t("Cancel job {id}? This cannot be undone.", { id: job_id }))) {
              act({ ...command, action });
            }
          }}>{t(labels[action])}</button>
        ))}
      </div>
    </article>
  );
}
