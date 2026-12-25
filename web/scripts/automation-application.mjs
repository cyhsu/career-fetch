import { readFileSync } from "node:fs";
import { resolveInsideProject } from "../../apply-scope.mjs";
import { nextAction, selectOffers } from "../../lib/automation/admission.mjs";
import { checkBudget } from "../../lib/automation/budget.mjs";
import { checkHandoffRoot, prepareApplication } from "../../lib/automation/handoff.mjs";
import { digest, postingFingerprint, readJob } from "../../lib/automation/state.mjs";
import { loadYaml } from "../../lib/yaml-document.mjs";
import { getProfilePath } from "../src/lib/core/profile-path.mjs";
import { readOfferInputs } from "./automation-worker.mjs";

// Repeat admission against the canonical employer, never the original
// aggregator. Only an inline native form at this exact URL is supported.
async function verifyEmployer({ dataRoot, round_id, offer }, url) {
  const { title, company, location, workplaceType, employmentType, salary } = offer;
  const { selected, blocked } = await selectOffers({
    dataRoot, roundId: round_id, limit: 1, offers: [{ url, title, company, location, workplaceType, employmentType, salary }],
  });
  const [current] = selected;
  if (current?.url !== url) {
    return { url, result: blocked[0]?.reason === "closed" ? "expired" : "uncertain" };
  }
  return { url, result: "active", sameRole: true, complete: true, jd: current.verbatimJd };
}

/** Trusted runCv continuation. No AI call or debit: native motivation quotes
 * are report-only. Only explicit T06 grants may answer a question. The second argument
 * is an in-process loopback rehearsal seam, never part of a scan receipt. */
export async function prepareScheduledApplication(request, { rehearsalServer, checkEmployer } = {}) {
  const { dataRoot, job_id, offer, state, source, billing, schedule_id, round_id,
    planUsage, assertReady, isCurrent } = request;
  const stop = reason => ({ ok: false, reason });
  checkHandoffRoot(dataRoot);
  if (source !== "scheduled" || billing !== "subscription" || typeof assertReady !== "function"
      || typeof isCurrent !== "function" || Boolean(rehearsalServer) !== Boolean(checkEmployer)) {
    return stop("not_authorized");
  }
  const current = readJob({ dataRoot, job_id });
  if (!current || current.revision !== state?.revision || current.job_id !== state.job_id
      || current.fingerprint !== state.fingerprint) return stop("stale");
  const action = nextAction({ dataRoot, state: current, source });
  if (action.action !== "form") return stop(action.reason ?? "not_ready");
  const { url, verbatimJd } = offer;
  if (!verbatimJd?.trim() || postingFingerprint(url, digest(verbatimJd.trim())) !== current.fingerprint) {
    return stop("posting_mismatch");
  }
  const budget = () => checkBudget({
    dataRoot, job_id, source, schedule_id, round_id, billing, planUsage, step: "answer",
  });
  if (!isCurrent()) return stop("schedule_changed");
  const gate = budget();
  if (!gate.ok) return gate;
  assertReady();
  const readInputs = () => readOfferInputs({ dataRoot, verbatimJd });
  const profile = loadYaml(readFileSync(resolveInsideProject(dataRoot, getProfilePath(dataRoot)), "utf8"));
  const handoff = await prepareApplication({
    dataRoot, job_id, revision: current.revision, batch_id: round_id, profile,
    authorized: gate.ok, budgetAvailable: gate.ok, isAuthorized: () => isCurrent() && budget().ok,
    readInputs, employerUrl: url,
    checkEmployer: checkEmployer ?? (employerUrl => verifyEmployer(request, employerUrl)),
    rehearsalServer, formVariant: request.formVariant,
  });
  return { ...handoff, ok: handoff.status === "ready" };
}
