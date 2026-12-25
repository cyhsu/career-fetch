import { resolveInsideProject } from "../../apply-scope.mjs";
import { readBudget } from "../../lib/automation/budget.mjs";
import { recordSelection, SELECTION_REASONS } from "../../lib/automation/overview.mjs";
import { readJob } from "../../lib/automation/state.mjs";
import { forEachScanHistoryLine, parseScanHistoryLine, scanHistoryCell } from "../../lib/scan-history-columns.mjs";
import { readPlanUsage as claudeUsage } from "../src/lib/claude-plan-usage.mjs";

const STOP = new Set([
  "paused", "not_authorized", "step_not_allowed", "daily_limit", "round_limit", "rate_limited",
  "no_slot", "plan_unknown", "plan_exhausted", "billing_unknown", "cli_unavailable", "schedule_changed",
]);
const REASONS = new Set([
  ...STOP, ...SELECTION_REASONS, "busy", "cancelled", "needs_check", "needs_input", "already_evaluated_or_pending",
  "reservation_unconfirmed", "tracker_pending", "inputs_changed", "outcome_unknown", "timed_out",
  "posting_mismatch", "hard_stop", "suspicious", "low_fit", "no_score", "report_changed", "not_ready",
  "cv_failed", "review_disabled", "review_not_authorized", "invalid_review", "unsupported_claim", "mechanical_check_failed",
  "review_unavailable", "invalid_revision", "revision_unavailable", "ambiguous_edit",
  "employer_required", "jd_changed", "inputs_unavailable", "answers_unavailable", "playwright_unavailable",
  "unsupported_platform", "login", "session_expired", "form_unavailable", "unsupported_form", "unsupported_field",
  "ai_directed", "sensitive", "resume_missing", "questions_changed", "new_required", "attachment_mismatch",
  "blank", "option_reset", "truncated", "value_mismatch",
]);

function grantFor(budget, id) {
  return budget.schedules.find(s => s.schedule_id === id && s.accept_costs === true);
}

export function scheduledEvaluationEnabled({ dataRoot, job }) {
  const budget = readBudget({ dataRoot });
  return budget.daily_cap > 0 && grantFor(budget, job.id)?.steps.includes("evaluate") === true;
}

// An advisory snapshot only. The worker must still reserve each launch under
// the shared budget lock, including when another process took the last slot.
function allowance({ dataRoot, job, roundId, isCurrent }, step) {
  if (!isCurrent()) return { reason: "schedule_changed" };
  const budget = readBudget({ dataRoot });
  const grant = grantFor(budget, job.id);
  if (!grant || !budget.daily_cap) return { reason: "not_authorized" };
  if (!grant.steps.includes(step)) return { reason: "step_not_allowed" };
  if (budget.paused) return { reason: "paused" };
  if (budget.retry_at > Date.now()) return { reason: "rate_limited" };
  if (!budget.remaining) return { reason: "daily_limit" };
  if (budget.active >= budget.slots) return { reason: "no_slot" };
  if (step !== "evaluate") return {};
  const used = new Set(budget.calls.filter(c => c.schedule_id === job.id && c.round_id === roundId
    && c.step === "evaluate").map(c => c.job_id));
  const remaining = grant.round_cap - used.size;
  return remaining <= 0 ? { reason: "round_limit" } : {
    limit: Math.min(remaining, budget.remaining),
    constraint: remaining <= budget.remaining ? "round_limit" : "daily_limit",
  };
}

function candidates({ dataRoot, job, receipt, rolesFound }) {
  if (job.engine !== "portals") {
    if (receipt?.saved !== true || !Array.isArray(receipt.offers)
        || receipt.postingsKept !== receipt.offers.length) return [];
    // Never promote a truncated description, CLI options or origin hints to
    // verified inputs. Admission obtains its own employer evidence and JD.
    return receipt.offers.map(({ url, title, company, location, workplaceType, employmentType, salary }) =>
      ({ url, title, company, location, workplaceType, employmentType, salary }));
  }
  if (receipt?.version !== "careerops.scan.receipt@1" || receipt.dry_run !== false
      || !Array.isArray(receipt.added_urls) || receipt.added !== receipt.added_urls.length
      || receipt.added !== rolesFound) return [];
  // Only the receipt identifies this invocation's URLs. History provides
  // metadata for those URLs, never additional candidates from other scans.
  const urls = new Set(receipt.added_urls);
  const rows = new Map();
  const file = resolveInsideProject(dataRoot, process.env.CAREER_OPS_SCAN_HISTORY || "data/scan-history.tsv");
  forEachScanHistoryLine(file, line => {
    if (!urls.has(scanHistoryCell(line, "url"))) return;
    const row = parseScanHistoryLine(line);
    if (row.status !== "added" || row.first_seen !== receipt.date) return;
    rows.set(row.url, {
      url: row.url, title: row.title, company: row.company, location: row.location,
      firstSeen: row.first_seen, employmentType: row.employment_type, workplaceType: row.work_mode,
    });
  });
  return [...rows.values()];
}

async function freshUsage(readPlanUsage) {
  let planUsage;
  try { planUsage = await readPlanUsage(); } catch { return { reason: "plan_unknown" }; }
  const rows = planUsage?.rows;
  if (!Array.isArray(rows) || !rows.length || !rows.every(r => Number.isFinite(r?.percent) && r.percent >= 0)) {
    return { reason: "plan_unknown" };
  }
  if (rows.some(r => r.percent >= 100)) return { reason: "plan_exhausted" };
  return { planUsage };
}

/** In-process extension point. A CV worker must claim the job and reserve
 * its own call; the evaluation reservation never covers a downstream step. */
const defaultCv = async (request, services) => (await import("./automation-cv.mjs")).runCv(request, services);
const defaultApplication = async request =>
  (await import("./automation-application.mjs")).prepareScheduledApplication(request);

// Resume the original job with its verified offer and roundId. T06 puts a
// fully answered job back at read_form; this path never buys a new evaluation.
export async function runScheduledCv(context, {
  offer, job_id, runCv = defaultCv, readPlanUsage, prepareApplication = defaultApplication, cvServices,
}) {
  const { dataRoot, job, roundId, assertReady } = context;
  const gate = allowance(context, "cv");
  if (gate.reason && gate.reason !== "step_not_allowed") return gate;
  const { nextAction } = await import("../../lib/automation/admission.mjs");
  const state = readJob({ dataRoot, job_id });
  const action = nextAction({ dataRoot, state, source: "scheduled" });
  if (!["cv", "review", "form"].includes(action.action)) return { reason: action.reason ?? "not_ready" };
  const step = action.action === "form" ? "answer" : action.action;
  const granted = allowance(context, step);
  if (granted.reason) return granted;
  assertReady();
  const usage = await freshUsage(readPlanUsage);
  if (usage.reason) return usage;
  const current = allowance(context, step);
  if (current.reason) return current;
  return runCv({
    dataRoot, offer, job_id, source: "scheduled", schedule_id: job.id, round_id: roundId,
    billing: "subscription", planUsage: usage.planUsage, readPlanUsage, prepareApplication,
    isCurrent: context.isCurrent, assertReady,
  }, cvServices);
}

/** Invoked once, after the scheduler has durably recorded a successful free scan. */
export async function runScheduledAutomation(context, {
  selectOffers = async request => (await import("../../lib/automation/admission.mjs")).selectOffers(request),
  runOffer = async request => (await import("./automation-worker.mjs")).runOffer(request),
  readPlanUsage, runCv = defaultCv, prepareApplication, cvServices,
} = {}) {
  const { dataRoot, job, roundId, rolesFound, assertReady } = context;
  const summary = { selected: 0, completed: 0, blocked: 0, deferred: 0, failed: 0, reasons: {} };
  const count = (field, reason, n = 1) => {
    if (n <= 0) return;
    summary[field] += n;
    summary.reasons[reason] = (summary.reasons[reason] ?? 0) + n;
  };
  const defer = (reason, n) => {
    count("deferred", reason, n);
    return summary;
  };
  if (!rolesFound) return summary;
  let gate, offers;
  try {
    gate = allowance(context, "evaluate");
    if (gate.reason) return defer(gate.reason, rolesFound);
    offers = candidates(context);
  } catch { return defer("configuration_unavailable", rolesFound); }
  count("deferred", "receipt_unavailable", rolesFound - offers.length);
  if (!offers.length) return summary;
  const binPath = assertReady();
  readPlanUsage ??= () => claudeUsage({ candidates: [binPath] });
  cvServices ??= { binPath };
  let selection;
  try {
    selection = await selectOffers({ dataRoot, offers, roundId, limit: gate.limit });
    recordSelection({ dataRoot, offers, selection, limit: gate.limit, constraint: gate.constraint });
  } catch { return defer("admission_failed", offers.length); }
  const { selected, deferred, blocked } = selection;
  summary.selected = selected.length;
  for (const item of blocked) count("blocked", SELECTION_REASONS.includes(item.reason) ? item.reason : "unconfirmed");
  count("deferred", gate.constraint, deferred.length);
  for (const [index, offer] of selected.entries()) {
    const left = selected.length - index;
    if (summary.failed >= 3) return defer("failure_limit", left);
    let usage;
    try {
      const gate = allowance(context, "evaluate");
      if (gate.reason) return defer(gate.reason, left);
      assertReady();
      usage = await freshUsage(readPlanUsage);
      if (usage.reason) return defer(usage.reason, left);
      const current = allowance(context, "evaluate");
      if (current.reason) return defer(current.reason, left);
    } catch { return defer("setup_changed", left); }
    let result;
    try {
      result = await runOffer({
        dataRoot, offer, source: "scheduled", schedule_id: job.id, round_id: roundId, binPath,
        billing: "subscription", planUsage: usage.planUsage,
      });
    } catch { /* Never log worker errors or job content. */ }
    if (result?.ok !== true) {
      if (STOP.has(result?.reason)) return defer(result.reason, left);
      count("failed", REASONS.has(result?.reason) ? result.reason : "worker_failed");
      continue;
    }
    summary.completed++;
    if (runCv && result.job_id) {
      try {
        const cv = await runScheduledCv(context, {
          offer, job_id: result.job_id, runCv, readPlanUsage, prepareApplication, cvServices,
        });
        if (cv?.ok) summary.cvCompleted = (summary.cvCompleted ?? 0) + 1;
        else if (cv?.reason === "cv_failed") count("failed", "cv_failed");
        else if (cv?.reason !== "step_not_allowed") count("deferred", REASONS.has(cv?.reason) ? cv.reason : "cv_deferred");
      } catch { count("failed", "cv_failed"); }
    }
  }
  return summary;
}
