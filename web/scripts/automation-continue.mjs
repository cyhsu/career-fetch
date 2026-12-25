import { realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { getCodeRoot } from "../../path-resolver.mjs";
import { inboxOffer } from "../src/lib/automation-web.mjs";
import { employerUrl, nextAction, selectOffers } from "../../lib/automation/admission.mjs";
import { checkBudget } from "../../lib/automation/budget.mjs";
import { checkHandoffRoot, prepareHandoff } from "../../lib/automation/handoff.mjs";
import { continuationJob, OverviewError } from "../../lib/automation/overview.mjs";
import { paidPreflight, scheduledPreflight } from "../../lib/automation/preflight.mjs";
import { answersForJob } from "../../lib/automation/questions.mjs";
import { verifiedPosting } from "../../lib/automation/recovery.mjs";
import { digest, inputVersion, readJob, staleSteps } from "../../lib/automation/state.mjs";
import { readPlanUsage } from "../src/lib/claude-plan-usage.mjs";
import { reviewEnabled } from "../src/lib/cv-review-contract.mjs";
import { runCv } from "./automation-cv.mjs";
import { readOfferInputs } from "./automation-worker.mjs";

export { OverviewError };

function refuse(code) {
  throw new OverviewError(code, 422);
}

// Only command comes from HTTP. The server resolves the actual Claude binary;
// the optional third argument is for in-process synthetic fixtures only.
export async function continueManual({ dataRoot, resolveClaude }, command, {
  spawnDoctor, spawnCli, verify, cvServices, usage = readPlanUsage, rehearsalServer, formUrl,
} = {}) {
  dataRoot = realpathSync(dataRoot);
  const state = continuationJob({ dataRoot }, command);
  const { job_id, revision, fingerprint, inputs } = state;
  const key = { dataRoot, job_id };
  const form = command.action === "reopen_form";
  if (form) checkHandoffRoot(dataRoot);
  else if (job_id !== digest(JSON.stringify([fingerprint, inputVersion("evaluate", inputs)]))) {
    refuse("not-ready");
  }
  const posting = verifiedPosting({ dataRoot, state });
  if (!posting || !employerUrl(posting.url)) refuse("posting-unconfirmed");
  const billing = process.env.CAREER_OPS_AUTOMATION_BILLING ?? "subscription";
  const binPath = resolveClaude();
  const assertReady = () => {
    if (!reviewEnabled(dataRoot)) refuse("review-disabled");
    try {
      const fresh = scheduledPreflight({ spawnDoctor });
      if (fresh.warning || realpathSync(fresh.dataRoot) !== dataRoot || !binPath || !isAbsolute(binPath)
          || !["subscription", "metered"].includes(billing)) throw new Error();
      paidPreflight({ binPath, spawnCli });
    } catch { refuse("setup-required"); }
  };
  const isCurrent = () => {
    const current = readJob(key);
    return current?.fingerprint === fingerprint && current.created_at === state.created_at
      && current.report_num === state.report_num && !["paused", "cancelled"].includes(current.status)
      && reviewEnabled(dataRoot);
  };
  const readInputs = () => readOfferInputs({ dataRoot, verbatimJd: posting.jd });
  const sourcesCurrent = () => !staleSteps(inputs, {
    ...readInputs(), questions: inputs.questions, answers: inputs.answers,
  }).length;
  const select = async () => {
    const metadata = await inboxOffer(getCodeRoot(), dataRoot, { ...posting, role: posting.title }, state.scanner_key);
    return selectOffers({ dataRoot, offers: [{ ...metadata, ...posting }], limit: 1, roundId: `manual-${job_id}`, verify });
  };
  const plan = () => usage({ candidates: [binPath] });
  const manual = { ...key, source: "manual", billing };
  assertReady();
  if (!sourcesCurrent()) refuse("inputs-changed");
  if (state.status === "queued" && nextAction({ ...key, state, source: "manual" }).action !== state.step) {
    refuse("not-ready");
  }

  if (!form) {
    const { selected: [offer] } = await select();
    if (offer?.url !== posting.url || offer.fingerprint !== fingerprint) refuse("posting-unconfirmed");
    // Employer verification may have taken minutes. Recheck the click's exact
    // revision before transferring ownership to T02, not on its later revisions.
    continuationJob({ dataRoot }, command);
    if (!sourcesCurrent()) refuse("inputs-changed");
    const result = await runCv({ ...manual, offer, manualChoice: true, isCurrent, assertReady,
      readPlanUsage: plan }, { ...cvServices, binPath });
    if (!result.ok) refuse("cv-stopped");
    return { ok: true };
  }

  // Reopen an existing T06 answer set only. No discovery, answer model,
  // schedule grant or debit; T08 revalidates the grants before and after fill.
  if (!answersForJob({ ...key, handoff: true })?.length) refuse("answers-required");
  if (Boolean(rehearsalServer) !== Boolean(formUrl)) refuse("not-ready");
  let planUsage;
  const authorized = () => isCurrent() && checkBudget({ ...manual, step: "answer", planUsage }).ok;
  const refresh = async () => {
    if (billing === "subscription") planUsage = await plan();
    if (!authorized()) refuse("not-ready");
  };
  await refresh();
  continuationJob({ dataRoot }, command);
  const result = await prepareHandoff({
    ...key, revision, readInputs, employerUrl: posting.url, isAuthorized: authorized, rehearsalServer,
    async checkEmployer(url) {
      if (url !== posting.url) return null;
      const { selected: [current], blocked } = await select();
      assertReady();
      await refresh();
      if (current?.url !== url) return { url, result: blocked[0]?.reason === "closed" ? "expired" : "uncertain" };
      return { url, result: "active", sameRole: true, complete: true, jd: current.verbatimJd, formUrl };
    },
  });
  if (result.status !== "ready") refuse(result.reason === "playwright_unavailable" ? "browser-required" : "form-stopped");
  return { ok: true };
}
