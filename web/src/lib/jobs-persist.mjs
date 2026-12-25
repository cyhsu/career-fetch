// When the worker job list is written to localStorage.
//
// Every streamed chunk of a running job's output replaces the job list, and the
// provider used to serialize and store up to 40 jobs on each one, so a long
// evaluation rewrote the whole list hundreds of times. The stored copy only has
// to survive a reload, so while a job runs one write per `delayMs` is enough.
// A list with nothing running is written at once, because that is the state a
// reload must not lose (a job just finished or was removed), and `flush()`
// covers a page that goes away mid-stream.

/**
 * @template T
 * @param {object} options
 * @param {(jobs: T[]) => void} options.write - Store the list (the caller handles quota errors).
 * @param {(jobs: T[]) => boolean} options.isActive - True while any job is still running.
 * @param {number} [options.delayMs=1000] - At most one write per this many ms while active.
 * @param {(fn: () => void, ms: number) => unknown} [options.setTimer]
 * @param {(handle: unknown) => void} [options.clearTimer]
 */
export function createJobsPersister({ write, isActive, delayMs = 1000, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let pending = null; // the latest list not yet written, or null
  let timer = null;

  const writePending = () => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
    if (pending === null) return;
    const jobs = pending;
    pending = null;
    write(jobs);
  };

  return {
    /** Record the current list; written now if nothing runs, else within delayMs. */
    save(jobs) {
      pending = jobs;
      if (!isActive(jobs)) {
        writePending();
        return;
      }
      if (timer === null) timer = setTimer(writePending, delayMs);
    },
    /** Write whatever is pending now (page hide, unmount). */
    flush: writePending,
  };
}

export function isAutomationTicket(ticket) {
  return typeof ticket?.job_id === "string" && /^[a-f0-9]{64}$/.test(ticket.job_id)
    && Number.isSafeInteger(ticket.reportN) && ticket.reportN > 0;
}

// A reservation is not a saved report. Even a valid score only becomes a
// result after T01 verifies the matching tracker entry.
export function evaluationProgress(ticket, overview) {
  const rows = Array.isArray(overview?.jobs) ? overview.jobs.filter(job => job?.job_id === ticket?.job_id) : [];
  const row = rows?.[0];
  if (!isAutomationTicket(ticket) || rows.length !== 1 || row.report_num !== ticket.reportN) {
    return { status: "gated", label: "Background job not confirmed. Check Automation before retrying." };
  }
  if (row.status === "cancelled") return { status: "error", label: "Cancelled in Automation" };
  if (row.status === "needs_check" || row.error) {
    return { status: "gated", label: `Check Automation: ${row.error ?? "needs review"}` };
  }
  if (row.has_report === true && ["cv", "review", "form"].includes(row.step)
      && Number.isFinite(row.score) && row.score >= 0 && row.score <= 5) {
    const metric = row.metrics?.find(item => item.step === "evaluate");
    const cost = metric?.unpriced === 0 && Number.isFinite(metric.cost_usd)
      ? `$${metric.cost_usd.toFixed(2)}` : "cost unknown";
    return { status: "done", score: row.score, label: `Evaluation saved · ${cost}` };
  }
  if (row.status === "running" && ["evaluate", "track"].includes(row.step)) return null;
  return { status: "gated", label: `Check Automation: ${row.step} · ${row.status}` };
}

export function restoreStoredJobs(stored, now) {
  if (!Array.isArray(stored)) return [];
  return stored.map((job) => {
    if (job?.status !== "running") return job;
    const steps = Array.isArray(job.steps) ? job.steps : [];
    if (job.kind === "evaluate" && isAutomationTicket(job.automation)) return job;
    if (job.awaitingBackground) {
      return {
        ...job,
        status: "gated",
        steps: [...steps, { kind: "status", label: "Check Automation before retrying. The request may have started.", ts: now }],
      };
    }
    return {
      ...job,
      status: "error",
      steps: [...steps, { kind: "status", label: "Interrupted (page reloaded)", ts: now }],
    };
  });
}

export function saveJobsAfterOpen(persister, ready, jobs) {
  if (!ready || !persister) return;
  persister.save(jobs);
}
