#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import * as yaml from "js-yaml";
import {
  isSafeScheduledId,
  readScheduledStore,
  withResourceLock,
  withScheduledStore,
} from "../src/lib/scheduled-jobs-store.mjs";
import { nextScheduledRun, onAllowedWeekday } from "../src/lib/scheduled-cadence.mjs";
import { isMainModule } from "../../lib/is-main-module.mjs";
import { scheduledRunnerResourcePath, scheduledStorePath } from "../src/lib/scheduled-runner-path.mjs";
import { isPluginInstallCopy, UnsafeDataRootError } from "../../path-resolver.mjs";
import { paidPreflight, scheduledPreflight } from "../../lib/automation/preflight.mjs";
import { pollLinkedInInbox } from "../../lib/linkedin-auto.mjs";
import { getProfilePath } from "../src/lib/core/profile-path.mjs";
import { scanFailureMessage } from "../src/lib/scheduled-scan-error.mjs";
import { runScheduledAutomation, scheduledEvaluationEnabled } from "./automation-schedule.mjs";

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const MAX_RUNS = 100;
export const MAX_ATTEMPTS = 3;
export const SCAN_TIMEOUT_MS = 25 * 60 * 1_000;
const MIN_SCAN_TIMEOUT_MINUTES = 5;
const MAX_SCAN_TIMEOUT_MINUTES = 600;
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;
export const QUEUE_CLAIM_STALE_MS = 30 * 1_000;

const nowIso = () => new Date().toISOString();

export const nextFutureRun = nextScheduledRun;

export function enqueueDueJobs(store, nowMs = Date.now(), origin = "scheduled") {
  let queued = 0;
  for (const job of store.jobs) {
    if (job.status !== "active") continue;
    const dueAt = job.nextRunAt || job.startAt;
    const dueMs = Date.parse(dueAt);
    if (!Number.isFinite(dueMs) || dueMs > nowMs) continue;

    const timezone = job.timezone || "UTC";
    // A run due on a day the job skips (its first run, or one saved before the
    // days changed) is passed over, and the schedule moves on. An allowed run
    // that came due after it and before this tick still queues once.
    const allowedDue = onAllowedWeekday(dueMs, timezone, job.weekdays)
      || Date.parse(nextScheduledRun(job.startAt, job.every, job.unit, dueMs, timezone, job.weekdays) ?? "") <= nowMs;
    if (allowedDue && !store.queue.some((item) => item.jobId === job.id)) {
      store.queue.push({ id: randomUUID(), jobId: job.id, queuedAt: new Date(nowMs).toISOString(), origin });
      queued += 1;
    }

    const nextRunAt = nextScheduledRun(job.startAt, job.every, job.unit, nowMs, timezone, job.weekdays);
    if (nextRunAt) job.nextRunAt = nextRunAt;
    job.updatedAt = new Date(nowMs).toISOString();
  }
  return queued;
}

function claimIsStale(item, nowMs) {
  if (!item.claimToken || !item.claimedAt) return false;
  const claimedMs = Date.parse(item.claimedAt);
  return !Number.isFinite(claimedMs) || nowMs - claimedMs >= QUEUE_CLAIM_STALE_MS;
}

function claimQueueItem(store, item, job, nowMs, trigger) {
  if (item.claimToken && !claimIsStale(item, nowMs)) return null;
  const run = item.runId && store.runs.find((candidate) => candidate.id === item.runId && candidate.jobId === job.id);
  // A scheduler retry cannot turn a manual or pre-upgrade claim into a paid round.
  const origins = [trigger, item.origin];
  if (item.claimToken || item.runId) origins.push(run?.origin);
  const origin = origins.includes("manual") ? "manual"
    : origins.every((value) => value === "scheduled") ? "scheduled" : "unknown";
  item.origin = origin;
  if (item.claimToken && run) run.message = "Requeued after an interrupted worker.";
  const claimToken = randomUUID();
  item.claimToken = claimToken;
  item.claimedAt = new Date(nowMs).toISOString();
  if (!item.runId || !isSafeScheduledId(item.runId)) item.runId = randomUUID();
  if (run) {
    run.origin = origin;
    run.state = "running";
    run.at = new Date(nowMs).toISOString();
    run.attempt = (run.attempt || 0) + 1;
  } else {
    store.runs.unshift({ id: item.runId, jobId: job.id, origin, at: new Date(nowMs).toISOString(), state: "running", attempt: 1, engine: job.engine || "full" });
  }
  return { job: structuredClone(job), queueId: item.id, runId: item.runId, claimToken, origin };
}

export function claimDueJob(store, nowMs = Date.now(), trigger = "scheduled") {
  for (const item of store.queue) {
    const job = store.jobs.find((candidate) => candidate.id === item.jobId && candidate.status === "active");
    if (!job) continue;
    const claim = claimQueueItem(store, item, job, nowMs, trigger);
    if (claim) return claim;
  }
  return null;
}

export function claimManualJob(store, jobId, nowMs = Date.now()) {
  const job = store.jobs.find((candidate) => candidate.id === jobId && candidate.status !== "deleted");
  if (!job) return null;
  let item = store.queue.find((candidate) => candidate.jobId === jobId);
  if (!item) {
    item = { id: randomUUID(), jobId, queuedAt: new Date(nowMs).toISOString() };
    store.queue.push(item);
  }
  return claimQueueItem(store, item, job, nowMs, "manual");
}

export const runnerResourcePath = scheduledRunnerResourcePath;

function numericFilter(value, fallback, minimum, maximum = Number.POSITIVE_INFINITY) {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.round(number)));
}

export function buildScanCommand(job) {
  const filters = job.filters || {};
  const sinceDays = numericFilter(filters.sinceDays, 7, 1);
  if (job.engine === "portals") {
    return {
      script: "scan.mjs",
      args: ["--since", String(sinceDays), "--quiet"],
    };
  }

  const ats = Array.isArray(filters.ats) && filters.ats.length
    ? filters.ats.join(",")
    : "greenhouse,lever,ashby,workday";
  const limit = numericFilter(filters.limitPerAts, 150, 50, 500);
  return {
    script: "scan-ats-full.mjs",
    args: ["--since", String(sinceDays), "--ats", ats, "--limit", String(limit), "--json"],
  };
}

export function extractRolesFound(engine, stdout, fallback = 0) {
  if (engine === "full") {
    try {
      const result = JSON.parse(stdout);
      return Number.isFinite(Number(result.postingsKept)) ? Number(result.postingsKept) : 0;
    } catch {
      return 0;
    }
  }
  const match = stdout.match(/New offers added:\s*(\d+)/i);
  return match ? Number(match[1]) : fallback;
}

// An empty job list keeps the user's own portals.yml list instead of clearing it.
function listOrFallback(jobList, portalsList) {
  if (Array.isArray(jobList) && jobList.length) return jobList;
  return Array.isArray(portalsList) ? portalsList : [];
}

const WORKPLACE = new Set(["remote", "hybrid", "onsite"]);
const EMPLOYMENT = new Set(["full_time", "part_time", "contract", "temporary", "internship"]);
const nameList = (v) => (Array.isArray(v) ? v.filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim()) : []);

/**
 * The job's salary, workplace, employment-type and company settings as
 * portals.yml blocks, the keys scan.mjs and scan-ats-full.mjs read. A setting
 * the job leaves empty keeps the block portals.yml already has. A posting that
 * states no salary, workplace or type is still kept, as in Explore.
 */
export function postingFilterBlocks(filters, base = {}) {
  const out = {};
  const min = numericFilter(filters.salaryMin, 0, 0, 2_000_000);
  const max = numericFilter(filters.salaryMax, 0, 0, 2_000_000);
  if (min || max) out.salary_filter = { min, max: max && max >= min ? max : 0, currency: "USD" };
  const workplace = nameList(filters.workplace).filter((w) => WORKPLACE.has(w));
  if (workplace.length) out.workplace_filter = { allow: workplace, include_unknown: true };
  const employment = nameList(filters.employment).filter((e) => EMPLOYMENT.has(e));
  if (employment.length) out.employment_type_filter = { allow: employment, include_unknown: true };
  const only = nameList(filters.onlyCompanies);
  const exclude = nameList(filters.excludeCompanies);
  if (only.length || exclude.length) {
    const prev = base.company_filter && typeof base.company_filter === "object" ? base.company_filter : {};
    out.company_filter = { only: only.length ? only : nameList(prev.only), exclude: exclude.length ? exclude : nameList(prev.exclude) };
  }
  return out;
}

export function writeJobPortals(root, job) {
  if (!isSafeScheduledId(job.id)) throw new Error("Invalid scheduled job identifier.");
  const portalsPath = path.join(root, "portals.yml");
  const base = yaml.load(fs.readFileSync(portalsPath, "utf8"));
  if (!base || typeof base !== "object") throw new Error("portals.yml must contain a mapping");

  const filters = job.filters || {};
  const positive = Array.isArray(filters.positive)
    ? filters.positive.filter((value) => typeof value === "string" && value.trim())
    : [];
  const fallbackPositive = Array.isArray(base.title_filter?.positive)
    ? base.title_filter.positive.filter((value) => typeof value === "string" && value.trim())
    : [];
  if (!positive.length && !fallbackPositive.length) {
    throw new Error("Scheduled scans require title keywords in the job or portals.yml title_filter.positive.");
  }
  base.title_filter = {
    ...(base.title_filter || {}),
    positive: positive.length ? positive : fallbackPositive,
    negative: listOrFallback(filters.negative, base.title_filter?.negative),
  };
  if (base.title_filter_full) {
    base.title_filter_full = {
      ...base.title_filter_full,
      ...base.title_filter,
      negative: listOrFallback(filters.negative, base.title_filter_full.negative),
    };
  }
  base.location_filter = {
    ...(base.location_filter || {}),
    allow: listOrFallback(filters.allow, base.location_filter?.allow),
    block: listOrFallback(filters.block, base.location_filter?.block),
    block_hard: listOrFallback(filters.blockHard, base.location_filter?.block_hard),
    always_allow: listOrFallback(filters.alwaysAllow, base.location_filter?.always_allow),
  };

  Object.assign(base, postingFilterBlocks(filters, base));

  const tempDir = path.join(root, "data", "tmp");
  // The overlay carries the user's own title and location filters. Owner-only
  // permissions while it lives under data/tmp, the same rule the PII token map
  // follows: another account on a shared machine has no business reading it.
  fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });
  const tempPath = path.join(tempDir, `scheduled-${job.id}-${randomUUID()}.yml`);
  fs.writeFileSync(tempPath, yaml.dump(base, { lineWidth: 120, noRefs: true }), { encoding: "utf8", mode: 0o600 });
  return tempPath;
}

function readFullCheckpoint(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, "data", "cache", "ats-full-checkpoint.json"), "utf8"));
  } catch {
    return null;
  }
}

function checkpointCurrentResumable(current) {
  if (current === null) return true;
  if (!current || typeof current !== "object" || Array.isArray(current)) return false;
  if (typeof current.name !== "string") return false;
  if (!Number.isInteger(current.resumeAt) || current.resumeAt < 0) return false;
  if (!Number.isInteger(current.datasetLen) || current.datasetLen < 0) return false;
  if (current.deferred === undefined) return true;
  return Array.isArray(current.deferred)
    && current.deferred.every((index) => Number.isInteger(index) && index >= 0);
}

function hasResumableCheckpointShape(root) {
  const checkpoint = readFullCheckpoint(root);
  if (!checkpoint || checkpoint.version !== 1) return false;
  return checkpointCurrentResumable(checkpoint.current);
}

function parseScanResult(stdout) {
  try {
    const result = JSON.parse(stdout);
    if (!result || typeof result !== "object" || Array.isArray(result)) return null;
    return result;
  } catch {
    return null;
  }
}

function stoppedSweepMessage(saved, postingsKept, checkpointAvailable) {
  const count = Number(postingsKept);
  const known = Number.isFinite(count);
  const resume = checkpointAvailable === true ? " The next run continues this sweep." : "";
  if (saved === true && known) {
    return `Sweep stopped before it finished. Saved ${count} matching role${count === 1 ? "" : "s"}.${resume}`;
  }
  if (saved === false && known && count > 0) {
    return `Sweep stopped before it finished. ${count} matching role${count === 1 ? "" : "s"} were not saved.`;
  }
  return `Sweep stopped before it finished.${resume}`;
}

function stoppedSweepResult(startedAt, attempt, saved, postingsKept, checkpointAvailable) {
  const count = Number(postingsKept);
  return {
    state: "failed",
    attempt,
    rolesFound: saved === true && Number.isFinite(count) ? count : 0,
    durationMs: Date.now() - startedAt,
    message: stoppedSweepMessage(saved, postingsKept, checkpointAvailable),
  };
}

function outageStoppedMessage(parsed) {
  const count = Number(parsed.postingsKept);
  const known = Number.isFinite(count);
  const saved = parsed.saved === true;
  let message;
  if (saved && known) {
    message = `Resolver stopped the sweep. Saved ${count} matching role${count === 1 ? "" : "s"}.`;
  } else if (saved !== true && known && count > 0) {
    message = `Resolver stopped the sweep. ${count} matching role${count === 1 ? "" : "s"} were not saved.`;
  } else {
    message = "Resolver stopped the sweep.";
  }
  if (parsed.outageCheckpointWritten === true) {
    message += " The next run continues this sweep.";
  }
  return message;
}

function outageStoppedResult(startedAt, attempt, parsed) {
  const count = Number(parsed.postingsKept);
  return {
    state: "failed",
    attempt,
    rolesFound: parsed.saved === true && Number.isFinite(count) ? count : 0,
    durationMs: Date.now() - startedAt,
    message: outageStoppedMessage(parsed),
  };
}

/*
 * Keep the temporary portal overlay scoped to each retry. A thrown setup or
 * spawn error is retryable just like a non-zero scanner exit, while cleanup
 * still runs before the next attempt. A scanner that ran into the timeout is
 * not retried: the same sweep would hit the same limit, three times over.
 */

/**
 * The scan's time limit: the job's own `scanTimeoutMinutes`, then
 * CAREER_OPS_SCHEDULED_SCAN_TIMEOUT_MINUTES, then 25 minutes.
 */
export function scanTimeoutMs(job, env = process.env) {
  for (const value of [job.scanTimeoutMinutes, env.CAREER_OPS_SCHEDULED_SCAN_TIMEOUT_MINUTES]) {
    if (value === undefined || value === null || String(value).trim() === "") continue;
    const minutes = Number(value);
    if (!Number.isFinite(minutes) || minutes <= 0) continue;
    return Math.min(MAX_SCAN_TIMEOUT_MINUTES, Math.max(MIN_SCAN_TIMEOUT_MINUTES, Math.round(minutes))) * 60_000;
  }
  return SCAN_TIMEOUT_MS;
}

export function executeJob(root, job, options = {}) {
  const spawnFn = options.spawnFn || spawnSync;
  const timeoutMs = scanTimeoutMs(job, options.env || process.env);
  const startedAt = Date.now();
  let lastError = "Scan failed";
  let finalAttempt = MAX_ATTEMPTS;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    let tempPortals = null;
    try {
      tempPortals = writeJobPortals(root, job);
      const command = buildScanCommand(job);
      const args = [...command.args];
      const portalReceipt = command.script === "scan.mjs" && options.onReceipt;
      if (portalReceipt) args.push("--json");
      if (command.script === "scan-ats-full.mjs" && hasResumableCheckpointShape(root)) args.push("--resume-if-compatible");
      const scanRunId = `${startedAt}-${attempt}-${randomUUID()}`;
      const result = spawnFn(
        process.execPath,
        [command.script, ...args],
        {
          cwd: CODE_ROOT,
          env: {
            ...process.env,
            CAREER_OPS_ROOT: root,
            CAREER_OPS_PORTALS: tempPortals,
            // The scanner stamps this on partialSave. A timeout drops stdout,
            // and a fallback checkpoint write keeps the previous savedAt, so
            // the timestamp cannot say which attempt saved the roles.
            CAREER_OPS_SCAN_RUN: scanRunId,
            // The scanner runs with cwd = the checkout; a relative override is
            // resolved here, the way the web resolves it, so both read one file.
            ...(process.env.CAREER_OPS_PROFILE?.trim() ? { CAREER_OPS_PROFILE: getProfilePath(root) } : {}),
          },
          encoding: "utf8",
          timeout: timeoutMs,
          maxBuffer: MAX_OUTPUT_BYTES,
          windowsHide: true,
        },
      );

      // scan.mjs --json exits 2 for even one failed board. Keep the ordinary
      // scheduled scan's all-targets-failed rule, not a retry of a saved scan.
      const receipt = portalReceipt && parseScanResult(result.stdout);
      const partial = receipt?.version === "careerops.scan.receipt@1" && result.status === 2
        && !result.error && !result.signal && Array.isArray(receipt.failed_boards)
        && receipt.scanned > receipt.failed_boards.length;
      if (result.status === 0 || partial) {
        const engine = job.engine || "full";
        if (engine === "full") {
          const parsed = parseScanResult(result.stdout || "");
          if (parsed?.stoppedByOutage === true) {
            return outageStoppedResult(startedAt, attempt, parsed);
          }
          if (parsed && parsed.stoppedEarly !== true) {
            const rolesFound = extractRolesFound(engine, result.stdout || "");
            if (!result.error && !result.signal) options.onReceipt?.(parsed);
            return {
              state: "success",
              attempt,
              rolesFound,
              durationMs: Date.now() - startedAt,
              message: `Scan finished with ${rolesFound} matching role${rolesFound === 1 ? "" : "s"}.`,
            };
          }
          if (parsed?.stoppedEarly === true) {
            return stoppedSweepResult(startedAt, attempt, parsed.saved, parsed.postingsKept, parsed.checkpointAvailable === true);
          }
          // spawnSync with a timeout drops the handler's stdout and still reports status 0.
          // partialSave counts only when this attempt stamped it. An older
          // count stays in the checkpoint and is not reported as this run's.
          if (result.error?.code === "ETIMEDOUT") {
            const checkpoint = readFullCheckpoint(root);
            const partial = checkpoint?.partialSave;
            const thisRun = partial?.runId === scanRunId;
            const available = Boolean(checkpoint?.current) && hasResumableCheckpointShape(root);
            return stoppedSweepResult(
              startedAt,
              attempt,
              thisRun ? partial.saved : undefined,
              thisRun ? partial.postingsKept : undefined,
              available,
            );
          }
          return {
            state: "failed",
            attempt,
            rolesFound: 0,
            durationMs: Date.now() - startedAt,
            message: "Scanner exited 0 without a readable result.",
          };
        }
        if (receipt && !result.error && !result.signal) options.onReceipt(receipt);
        const rolesFound = extractRolesFound(engine, (portalReceipt ? result.stderr : result.stdout) || "",
          Number.isSafeInteger(receipt?.added) ? receipt.added : 0);
        return {
          state: "success",
          attempt,
          rolesFound,
          durationMs: Date.now() - startedAt,
          message: `Scan finished with ${rolesFound} matching role${rolesFound === 1 ? "" : "s"}.`,
        };
      }
      lastError = receipt?.version === "careerops.scan.receipt@1" && result.status === 2
        ? "Every scan target failed; no board could be read."
        : scanFailureMessage(result, { timeoutMs });
      if (result.error?.code === "ETIMEDOUT") {
        finalAttempt = attempt;
        break;
      }
    } catch (error) {
      lastError = scanFailureMessage({ error });
    } finally {
      if (tempPortals) {
        try {
          fs.rmSync(tempPortals, { force: true });
        } catch {
          // Temporary filter cleanup is best effort.
        }
      }
    }
  }

  return {
    state: "failed",
    attempt: finalAttempt,
    rolesFound: 0,
    durationMs: Date.now() - startedAt,
    message: lastError,
  };
}

export async function recordCompletion(storePath, claim, result, inMemoryStore = null) {
  const at = nowIso();
  const apply = (store) => {
    const job = claim.job;
    const queueItem = claim.queueId && store.queue.find((item) => item.id === claim.queueId && item.claimToken === claim.claimToken);
    // A stale worker may finish after another worker reclaimed the item. Its
    // result must not overwrite the newer claim's run or job metadata.
    if (claim.queueId && !queueItem) return false;
    const current = store.jobs.find((item) => item.id === job.id);
    if (current) {
      current.lastRunAt = at;
      current.rolesFoundCount = result.rolesFound;
      current.updatedAt = at;
      if (result.state === "failed") current.lastError = result.message;
      else delete current.lastError;
    }

    const run = store.runs.find((item) => item.id === claim.runId && item.jobId === job.id);
    if (run) Object.assign(run, { at, durationMs: result.durationMs, state: result.state, attempt: result.attempt, message: result.message, rolesFound: result.rolesFound, engine: job.engine || "full" });
    else store.runs.unshift({ id: claim.runId || randomUUID(), jobId: job.id, origin: claim.origin, at, durationMs: result.durationMs, state: result.state, attempt: result.attempt, message: result.message, rolesFound: result.rolesFound, engine: job.engine || "full" });
    store.queue = store.queue.filter((item) => !(item.id === claim.queueId && item.claimToken === claim.claimToken));
    if (store.runs.length > MAX_RUNS) store.runs = store.runs.slice(0, MAX_RUNS);
    return true;
  };
  return inMemoryStore ? apply(inMemoryStore) : withScheduledStore(storePath, apply);
}

async function takeDueJob(storePath, trigger) {
  return withScheduledStore(storePath, (store) => {
    const now = Date.now();
    enqueueDueJobs(store, now, trigger);
    return claimDueJob(store, now, trigger);
  });
}

function requestedJobId(args) {
  const index = args.indexOf("--job");
  if (index < 0) return null;
  if (!isSafeScheduledId(args[index + 1])) throw new Error("Invalid scheduled job identifier.");
  return args[index + 1];
}

/**
 * Stamp `<store>.tick`, the last-check time the Scheduled scans page shows.
 * Only the runner writes this heartbeat, after doctor accepts the data root.
 */
export function touchTick(storePath, now = new Date()) {
  const tick = `${storePath}.tick`;
  try {
    fs.mkdirSync(path.dirname(tick), { recursive: true });
    fs.closeSync(fs.openSync(tick, "a"));
    fs.utimesSync(tick, now, now);
  } catch (error) {
    process.stderr.write(`scheduler tick: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

/**
 * Only a genuine scheduler claim can advance past the free scan. Dependency
 * injection is in-process only; neither CLI flags nor job fields select code.
 */
export async function runScheduledJobs({
  args = process.argv.slice(2), spawnDoctor, spawnCli, spawnScan, paid, automationServices, onPreflight,
  log = (line) => process.stderr.write(`${line}\n`),
} = {}) {
  const { dataRoot: root, warning } = scheduledPreflight({ spawnDoctor });
  const storePath = scheduledStorePath(root);
  if (isPluginInstallCopy(storePath)) throw new UnsafeDataRootError(storePath, "Scheduled store");
  onPreflight?.(storePath);
  if (warning) log(warning);
  const manualJobId = requestedJobId(args);
  const trigger = args.length === 0 ? "scheduled" : manualJobId || args.includes("--interactive") ? "manual" : "unknown";
  const runnerResource = runnerResourcePath(storePath);
  // A start from the page's "Check due jobs now" is not the outside scheduler
  // checking in, so it must not refresh the heartbeat the page reports.
  if (trigger === "scheduled") touchTick(storePath);

  return withResourceLock(
    runnerResource,
    async () => {
      // The inbox belongs to the 15-minute worker. Running one job by hand does not drain it.
      // The poll shares this lock so two workers cannot plan the same alert.
      if (!manualJobId) {
        try {
          await pollLinkedInInbox(root, { log });
        } catch (error) {
          log(`linkedin inbox: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      let claim;
      if (manualJobId) {
        claim = await withScheduledStore(storePath, (store) => {
          const job = store.jobs.find((item) => item.id === manualJobId && item.status !== "deleted");
          if (!job) throw new Error("Scheduled job not found.");
          const manualClaim = claimManualJob(store, manualJobId);
          if (!manualClaim) throw new Error("Scheduled job is already running.");
          return manualClaim;
        });
      } else {
        claim = await takeDueJob(storePath, trigger);
      }

      if (!claim) return { status: "idle" };

      const scheduled = !warning && claim.origin === "scheduled";
      const context = { dataRoot: root, job: claim.job, roundId: claim.runId };
      let capture = false;
      if (scheduled && paid === undefined) {
        try { capture = scheduledEvaluationEnabled(context); }
        catch { log("Scheduled automation skipped: unreadable budget."); }
      }
      let receipt;
      const result = executeJob(root, claim.job, {
        spawnFn: spawnScan,
        onReceipt: capture ? (value) => { receipt = value; } : undefined,
      });
      const current = await recordCompletion(storePath, claim, result);
      if (result.state === "failed") throw new Error(result.message);
      if (current && scheduled) {
        const activeJob = () => readScheduledStore(storePath).jobs.find((j) => j.id === claim.job.id && j.status === "active");
        let binPath;
        const assertReady = () => {
          // Scans can take hours; do not reuse their setup check for a new paid claim.
          const fresh = scheduledPreflight({ spawnDoctor });
          if (fresh.dataRoot !== root) throw new Error("Paid processing stopped: data root changed during the scan.");
          if (fresh.warning) throw new Error(fresh.warning);
          binPath = paidPreflight({ spawnCli, binPath });
          return binPath;
        };
        if (capture) {
          const isCurrent = () => {
            const job = activeJob();
            return job && job.engine === claim.job.engine && JSON.stringify(job.filters) === JSON.stringify(claim.job.filters);
          };
          result.automation = await runScheduledAutomation({
            ...context, receipt, rolesFound: result.rolesFound, assertReady, isCurrent,
          }, automationServices);
          log(`Scheduled automation ${claim.runId}: ${JSON.stringify(result.automation)}`);
        } else if (paid?.run && paid.enabledFor) {
          const job = activeJob();
          if (job && await paid.enabledFor({ ...context, job }) === true) {
            assertReady();
            await paid.run({ ...context, job });
          }
        }
      }
      return { status: "success", jobId: claim.job.id, ...result };
    },
    { timeoutMs: 1_000, staleMs: SCAN_TIMEOUT_MS * MAX_ATTEMPTS + 60_000 },
  );
}

if (isMainModule(import.meta.url)) {
  let logFile;
  const log = (line) => {
    process.stderr.write(`${line}\n`);
    if (logFile) fs.appendFileSync(logFile, `${line}\n`, { mode: 0o600 });
  };
  runScheduledJobs({
    log,
    onPreflight(store) {
      const expected = path.join(path.dirname(store), "scheduled-jobs.log");
      if (process.env.CAREER_OPS_SCHEDULE_LOG === expected) {
        fs.mkdirSync(path.dirname(store), { recursive: true });
        logFile = expected;
      }
    },
  })
    .then((result) => {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    })
    .catch((error) => {
      log(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
