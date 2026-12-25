#!/usr/bin/env node
/**
 * One verified offer per process. The scheduler imports runOffer after its
 * doctor/auth preflight. Web can instead spawn(process.execPath, [script], {
 *   cwd: codeRoot, env: {...process.env, CAREER_OPS_ROOT: dataRoot},
 *   detached: true, windowsHide: true, shell: false, stdio: ["pipe","pipe","ignore"]
 * }). End stdin with one JSON object {offer, source:"manual", billing,
 * planUsage?, evaluationSections?, postedAt?}. Construct it server-side from
 * T04 and trusted settings, NEVER forward the HTTP body. Neither paths nor
 * commands nor prompts go in argv. Drain optional stdout NDJSON (started,
 * result); do not kill on HTTP close. Cancel explicitly with cancelWork using
 * the started job_id, attempt_id and revision. T01, not stdout, is durable.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getCodeRoot, getDataRoot, isPluginInstallCopy } from "../../path-resolver.mjs";
import { parseReportFilename } from "../../check-jd-archive.mjs";
import { resolveTemplate } from "../../cv-templates.mjs";
import { unwrapReportUrlToken } from "../../tracker-parse.mjs";
import { isMainModule } from "../../lib/is-main-module.mjs";
import { localToday } from "../../lib/local-today.mjs";
import { machineSummarySection } from "../../lib/machine-summary-section.mjs";
import { trackerTsvLine } from "../../lib/tracker-addition.mjs";
import { loadYaml } from "../../lib/yaml-document.mjs";
import { checkBudget, finishCall } from "../../lib/automation/budget.mjs";
import { claimWork } from "../../lib/automation/claims.mjs";
import { STORY_BANK_SOURCE } from "../../lib/automation/evidence.mjs";
import { findClaude } from "../../lib/automation/preflight.mjs";
import { employerUrlKey, inspectArtifacts } from "../../lib/automation/recovery.mjs";
import { digest, inputDigests, inputVersion, postingFingerprint, readJob, staleSteps, updateJob } from "../../lib/automation/state.mjs";
import { prepareAutomationEvaluation } from "../src/lib/automation-execution.mjs";
import { getProfilePath } from "../src/lib/core/profile-path.mjs";
import { parseEvaluationOptions } from "../src/lib/evaluation-options.mjs";
import { parseReportMeta } from "../src/lib/report-persist.mjs";
import { isFatalClaudeStderr, parseClaudeEvent } from "../src/lib/run-cli-support.mjs";

const codeRoot = getCodeRoot();
export const spec = { id: "claude", name: "Claude Code", parseEvent: parseClaudeEvent, stderrIsFatal: isFatalClaudeStderr };
const nonempty = value => typeof value === "string" && Boolean(value.trim());

export { findClaude };

function localFile(root, name, optional = false, missing = "") {
  const file = path.resolve(root, name);
  const relative = path.relative(root, file);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Outside data root");
  let current = root;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat && optional) return missing;
    if (current === file ? !stat?.isFile() || stat.nlink !== 1 : !stat?.isDirectory()) {
      throw new Error("Invalid automation source");
    }
  }
  return fs.readFileSync(file, "utf8");
}

function checkWorkspace(dataRoot) {
  const additions = path.join(dataRoot, "batch/tracker-additions");
  if (process.env.CAREER_OPS_ADDITIONS
      && path.resolve(dataRoot, process.env.CAREER_OPS_ADDITIONS) !== additions) {
    throw new Error("Automation requires the root's tracker additions directory");
  }
  for (const dir of ["data", "data/templates", "batch", "batch/tracker-additions", "batch/tracker-additions/merged"]) {
    const stat = fs.lstatSync(path.join(dataRoot, dir), { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error("Unsafe automation directory");
  }
}

/** Re-read the same local sources before publishing. Never accept hashes from the offer. */
export function readOfferInputs({ dataRoot, verbatimJd }) {
  const read = (name, optional) => localFile(dataRoot, name, optional);
  const profilePath = getProfilePath(dataRoot);
  const profile = loadYaml(read(profilePath));
  const resume = read("resume.md");
  if (!nonempty(resume) || !profile || typeof profile !== "object" || Array.isArray(profile)) {
    throw new Error("Incomplete profile");
  }
  const contact = [];
  // Split only unambiguous contact fields. A number embedded in an experience
  // bullet, location or an unknown field must still invalidate the evaluation.
  for (const key of ["phone", "email", "wechat", "alternate_emails"]) {
    if (profile.candidate && Object.hasOwn(profile.candidate, key)) {
      contact.push([key, profile.candidate[key]]);
      delete profile.candidate[key];
    }
  }
  if (contact.length && !Object.keys(profile.candidate).length) delete profile.candidate;
  const content = resume.replace(/^(?:phone|tel|telephone|email):[ \t]*(?:[+\d(). -]+|[^\s@]+@[^\s@]+)(?:\r?\n|$)/gim,
    line => { contact.push(line); return ""; }).trimEnd();
  const experience = read("modes/_profile.md");
  // This switch authorizes the independent reviewer, not a new evaluation
  // or draft. All other house rules remain part of the evaluation identity.
  const custom = read("modes/_custom.md", true).replace(/^- Web CV review: (?:on|off)(?:\r?\n|$)/gm, "").trimEnd();
  const legacy = read(".career-ops-web/memory.md", true);
  const samples = path.join(dataRoot, "writing-samples");
  const evidence = [read("article-digest.md", true)];
  const stories = read(STORY_BANK_SOURCE, true);
  if (stories) evidence.push([STORY_BANK_SOURCE, stories]);
  const directory = fs.lstatSync(samples, { throwIfNoEntry: false });
  if (directory) {
    if (!directory.isDirectory()) throw new Error("Invalid writing samples");
    for (const file of fs.readdirSync(samples).filter(f => /\.(md|txt)$/i.test(f)).sort()) {
      evidence.push([file, read(path.join(samples, file))]);
    }
  }
  const template = resolveTemplate("cv", null, {
    userDir: path.join(dataRoot, "data/templates"), profilePath, fallback: true,
  });
  if (typeof profile.cv?.template === "string") {
    delete profile.cv.template;
    if (!Object.keys(profile.cv).length) delete profile.cv;
  }
  const bytes = fs.readFileSync(template);
  const facts = localFile(dataRoot, "config/cv-facts.json", true, null);
  return inputDigests({
    resume: content, profile: JSON.stringify([profile, custom, legacy]), experience,
    evidence: JSON.stringify(evidence), contact: JSON.stringify(contact), jd: verbatimJd,
    template: facts === null ? bytes : JSON.stringify([digest(bytes), facts]), questions: "", answers: "",
  });
}

function result(reason, state, usage) {
  const ok = ["completed", "recovered", "duplicate"].includes(reason) && !state?.error && Boolean(state?.verified.track);
  return {
    ok, reason,
    ...(state && { job_id: state.job_id, reportN: state.report_num }),
    ...(ok && { score: state.verified.evaluate.score }),
    ...(usage && { tokens: usage.tokens, costUsd: usage.cost_usd }),
  };
}

function reportIdentity(markdown) {
  const header = markdown.split(/^##\s/m, 1)[0];
  const urls = [...header.matchAll(/^\*\*URL:\*\*[ \t]*(.*)$/gim)];
  const scores = [...header.matchAll(/^\*\*Score:\*\*[ \t]*(.*)$/gim)];
  const title = header.match(/^#[ \t]+Evaluation:[ \t]+(.+?)[ \t]+(?:—|--|–|-)[ \t]+(.+)$/m);
  const meta = parseReportMeta(markdown);
  const summary = machineSummarySection(markdown).match(/^##[ \t]*Machine Summary\s+```(?:yaml|yml)?\s*\n([\s\S]*?)\n```/i);
  let score;
  try { score = summary && loadYaml(summary[1])?.score; } catch { return null; }
  if (urls.length !== 1 || scores.length !== 1 || !meta.ok || !title
      || meta.company !== title[1].trim() || meta.role !== title[2].trim()
      || !/^\d+(?:\.\d+)?\s*\/\s*5$/.test(scores[0][1].trim())
      || !["number", "string"].includes(typeof score) || !/^\d+(?:\.\d+)?(?:\/5)?$/.test(String(score))
      || Number(String(score).split("/")[0]) !== Number(scores[0][1].split("/")[0])) return null;
  return { ...meta, url: unwrapReportUrlToken(urls[0][1].trim()) };
}

function rebuildAddition(dataRoot, state, num) {
  const reports = path.join(dataRoot, "reports");
  const reportFile = fs.readdirSync(reports).find(file => parseReportFilename(file)?.reportNum === state.report_num);
  const { companySlug, date } = parseReportFilename(reportFile);
  const markdown = localFile(dataRoot, path.join(reports, reportFile));
  if (digest(markdown) !== state.verified.evaluate.sha256) throw new Error("Report changed");
  const meta = reportIdentity(markdown);
  if (!meta || postingFingerprint(meta.url, state.inputs.jd) !== state.fingerprint
      || !/^[a-z0-9-]+$/.test(companySlug)) throw new Error("Invalid tracker source");
  const tsv = trackerTsvLine({ ...meta, num, today: date, reportFile, notes: "" });
  const dir = path.join(dataRoot, "batch/tracker-additions");
  fs.mkdirSync(dir, { recursive: true });
  // Publish complete bytes without ever overwriting a concurrent addition.
  const staging = path.join(dir, `.recover-${randomUUID()}`);
  fs.writeFileSync(staging, tsv, { flag: "wx", mode: 0o600 });
  try { fs.linkSync(staging, path.join(dir, `${num}-${companySlug}.tsv`)); }
  finally { fs.unlinkSync(staging); }
}

async function repairTracker(handle, dataRoot, inputs, spawnFn) {
  const state = await handle.commit(async ({ state, reservedNum }) => {
    checkWorkspace(dataRoot);
    if (state.next === "rebuild_addition") rebuildAddition(dataRoot, state, reservedNum);
    if (inspectArtifacts({ dataRoot, state, inputs }).next !== "merge_tracker") return;
    await new Promise((resolve, reject) => {
      const child = spawnFn(process.execPath, [path.join(codeRoot, "merge-tracker.mjs")], {
        cwd: dataRoot, env: { ...process.env, CAREER_OPS_ROOT: dataRoot }, windowsHide: true, stdio: "ignore",
      });
      child.once("error", reject);
      child.once("close", code => code === 0 ? resolve() : reject(new Error("Tracker merge failed")));
    });
  }, { inputs });
  return result(state.verified.track ? "recovered" : state.error ?? "tracker_pending", state);
}

export function stillOwns(dataRoot, state) {
  const current = readJob({ dataRoot, job_id: state.job_id });
  return current?.status === "running" && current.revision === state.revision && current.attempt_id === state.attempt_id;
}

function failureCode({ event, timedOut, rateLimited }) {
  if (timedOut) return "timed_out";
  if (rateLimited) return "rate_limited";
  if (event.type !== "gated") return "worker_failed";
  // Persist only bounded codes, not the gate's free-text explanation.
  return ["agency_confirmation", "location_confirmation", "salary_confirmation"].includes(event.reason)
    ? event.reason : "confirmation_required";
}

/** One T02/T03 attempt. Do not hold the dispatch lock while awaiting child close. */
export async function dispatchWorker({ dataRoot, handle, budget, prepared, controller, services }) {
  const { state } = handle;
  const dispatched = await handle.dispatch(budget, prepared.launch);
  if (!dispatched.ok) return { stopped: result(dispatched.reason, state) };

  // Cancellation is a durable T01 transition, not an HTTP abort. The fence
  // checks the revision again even if a late result wins the polling race.
  const watch = () => {
    try { if (!stillOwns(dataRoot, state)) controller.abort(); }
    catch { controller.abort(); }
  };
  const timer = setInterval(watch, 200);
  timer.unref();
  let value, usage, status = "unknown";
  try {
    const { job_id, attempt_id, revision, report_num: reportN } = state;
    try {
      Promise.resolve(services.onStart?.({ job_id, attempt_id, revision, reportN })).catch(() => {});
    } catch { /* observer only */ }
    value = await dispatched.result;
    watch();
    status = controller.signal.aborted ? "cancelled" : value.rateLimited ? "rate_limited"
      : value.event ? "failed" : "done";
  } finally {
    clearInterval(timer);
    const call = await finishCall({ dataRoot, call_id: dispatched.call_id, status,
      usage: { tokens: value?.usage.tokens, cost_usd: value?.usage.costUsd } });
    usage = call.usage;
  }
  if (status === "cancelled") {
    if (stillOwns(dataRoot, state)) await handle.fail("outcome_unknown", usage);
    const latest = readJob({ dataRoot, job_id: state.job_id });
    return { stopped: result(latest?.status === "cancelled" ? "cancelled" : "outcome_unknown", state, usage) };
  }
  if (value.event) {
    const error = failureCode(value);
    await handle.fail(error, usage);
    return { stopped: result(value.event.type === "gated" ? value.event.reason : error, state, usage) };
  }
  return { value, usage };
}

async function evaluate(handle, request, run, services, budget, snapshot) {
  const { dataRoot } = request;
  const { state, reservedNum } = handle;
  const controller = new AbortController();
  const prepared = await prepareAutomationEvaluation({ ...run, reservedNum }, services, controller.signal);
  const inputs = snapshot();
  if (staleSteps(state.inputs, inputs).length) {
    await handle.commit(() => {}, { inputs });
    return result("inputs_changed", state);
  }
  const { stopped, value, usage } = await dispatchWorker({ dataRoot, handle, budget, prepared, controller, services });
  if (stopped) return stopped;
  if (reportIdentity(value.envelope.markdown)?.url !== run.input) {
    await handle.fail("worker_failed", usage);
    return result("posting_mismatch", state, usage);
  }
  const saved = await handle.commit(async () => {
    checkWorkspace(dataRoot);
    const event = await prepared.save(value);
    if (event.type !== "done") throw new Error("Evaluation persistence failed");
  }, { inputs: snapshot(), usage });
  return result(saved.verified.track ? "completed" : saved.error ?? "tracker_pending", saved, usage);
}

/**
 * Trusted scheduler API. offer is T04 output, not a URL to fetch. Supply
 * fresh planUsage for subscription billing. The final result contains only
 * {ok, reason, job_id?, reportN?, score?, tokens?, costUsd?}, never raw text.
 */
export async function runOffer({
  dataRoot, offer, source, schedule_id, round_id, billing, planUsage, evaluationSections,
  postedAt, onStart, spawnCli, spawnFn = spawn, binPath, cliId = "claude",
}) {
  let handle;
  try {
    if (!path.isAbsolute(dataRoot) || isPluginInstallCopy(dataRoot)) return result("invalid_root");
    dataRoot = fs.realpathSync(dataRoot);
    if (isPluginInstallCopy(dataRoot)) return result("invalid_root");
    checkWorkspace(dataRoot);
    if (cliId !== "claude") return result("unsupported_cli");
    const { url, verbatimJd, cleanJd } = offer ?? {};
    if (![url, verbatimJd, cleanJd].every(nonempty) || !parseEvaluationOptions(evaluationSections).ok
        || !["manual", "scheduled"].includes(source)) return result("invalid_request");
    const inputs = readOfferInputs({ dataRoot, verbatimJd });
    const fingerprint = postingFingerprint(url, inputs.jd);
    const job_id = digest(JSON.stringify([fingerprint, inputVersion("evaluate", inputs)]));
    const previous = readJob({ dataRoot, job_id });
    // T06 owns form digests. Revisiting an evaluation must not erase them.
    if (previous) {
      inputs.questions = previous.inputs.questions;
      inputs.answers = previous.inputs.answers;
      // A pending form or personal review belongs to the old CV. T02 will
      // not claim a needs_input job, so withdraw that stale proof first.
      if (previous.status === "needs_input" && staleSteps(previous.inputs, inputs)[0] === "cv") {
        await updateJob({ dataRoot, job_id, revision: previous.revision, action: "invalidate", inputs });
      }
    }
    const snapshot = () => ({
      ...readOfferInputs({ dataRoot, verbatimJd }), questions: inputs.questions, answers: inputs.answers,
    });
    const budget = { source, schedule_id, round_id, billing, planUsage, evaluationSections };
    const scanner_key = offer.originalUrl ? digest(employerUrlKey(offer.originalUrl)) : undefined;
    const request = { dataRoot, inputs, fingerprint, executor: source, scanner_key };
    if (!previous || (previous.step === "evaluate" && previous.status === "queued")) {
      const check = checkBudget({ ...budget, dataRoot, job_id, step: "evaluate" });
      if (!check.ok) return result(check.reason, previous);
      binPath ??= findClaude();
      if (!binPath || !path.isAbsolute(binPath)) return result("cli_unavailable", previous);
    }
    handle = await claimWork(request);
    if (!handle.claimed && handle.reason === "duplicate" && handle.state.step === "track") {
      handle = await claimWork({ ...request, step: "track" });
    }
    if (!handle.claimed) return result(handle.reason, handle.state);
    if (handle.state.step === "track") return await repairTracker(handle, dataRoot, snapshot(), spawnFn);
    if (!binPath) throw new Error("No authorized model invocation");
    const run = { input: url, verbatimJd, cleanJd, root: dataRoot, codeRoot, today: localToday(),
      spec, binPath, postedAt, evaluationSections };
    return await evaluate(handle, request, run, { onStart, spawnCli, spawnFn }, budget, snapshot);
  } catch {
    // A failed publish may already have written a valid report. commit
    // inspects the artifacts under the fence; never repay or roll it back.
    if (handle?.claimed) {
      try {
        if (stillOwns(dataRoot, handle.state)) await handle.fail("worker_failed");
        const state = readJob({ dataRoot, job_id: handle.state.job_id });
        const reason = state.status === "cancelled" ? "cancelled"
          : state.error ?? (state.step === "track" ? "tracker_pending" : "worker_failed");
        return result(reason, state, state.attempts.at(-1)?.usage);
      } catch { /* Unknown state is never permission to retry. */ }
    }
    return result("worker_failed");
  }
}

if (isMainModule(import.meta.url)) {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log("Usage: node web/scripts/automation-worker.mjs < request.json\nRead one verified offer, source and billing policy as JSON from stdin. Write NDJSON events to stdout.");
    process.exit(0);
  }
  process.stdout.on("error", () => {}); // The observer can disappear at any time.
  const emit = event => process.stdout.write(`${JSON.stringify(event)}\n`);
  let outcome;
  try {
    let text = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) {
      text += chunk;
      if (text.length > 2_000_000) throw new Error("Oversized worker request");
    }
    const { offer, source, billing, planUsage, evaluationSections, postedAt } = JSON.parse(text);
    if (source !== "manual" || !path.isAbsolute(process.env.CAREER_OPS_ROOT ?? "")) throw new Error("Invalid launch");
    outcome = await runOffer({ dataRoot: getDataRoot(), offer, source, billing, planUsage, evaluationSections, postedAt,
      onStart: event => emit({ type: "started", ...event }) });
  } catch { outcome = result("invalid_request"); }
  emit({ type: "result", ...outcome });
  if (!outcome.ok) process.exitCode = 1;
}
