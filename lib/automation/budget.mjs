/**
 * Shared admission for ONE model invocation, not a grant for a whole workflow.
 * The trusted worker supplies source, stable IDs, billing mode and fresh plan
 * telemetry. Never take those fields or configuration commands from a posting.
 */
import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { acquireDirLock, releaseOrWarn } from '../dir-lock.mjs';
import { isPluginInstallCopy, UnsafeDataRootError } from '../../path-resolver.mjs';
import { writeFileAtomic } from '../../tracker-utils.mjs';
import { parseEvaluationOptions } from '../../web/src/lib/evaluation-options.mjs';
import { estimateRunCost } from '../../web/src/lib/run-cost-estimate.mjs';
import { assertDispatch } from './claims.mjs';
import { digest, inputVersion, listJobs, readJob } from './state.mjs';

export const MODEL_STEPS = Object.freeze(['evaluate', 'cv', 'review', 'revise', 'answer']);
const terminal = ['done', 'failed', 'cancelled', 'unknown', 'rate_limited'];
const positive = n => Number.isSafeInteger(n) && n > 0;
const id = s => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(s);
const validSteps = steps => Array.isArray(steps) && steps.length > 0
  && new Set(steps).size === steps.length && [...steps].every(step => MODEL_STEPS.includes(step));

function check(ok, message = 'Invalid automation budget') {
  if (!ok) throw new Error(message);
}

function syncDir(path) {
  if (process.platform === 'win32') return;
  const fd = openSync(path, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function directory(dataRoot, create = false) {
  check(typeof dataRoot === 'string' && isAbsolute(dataRoot), 'Explicit absolute dataRoot required');
  let dir = realpathSync(dataRoot);
  if (isPluginInstallCopy(dir)) throw new UnsafeDataRootError(dir, 'dataRoot');
  for (const name of ['data', 'automation']) {
    const parent = dir;
    dir = join(parent, name);
    if (!lstatSync(dir, { throwIfNoEntry: false })) {
      if (!create) return null;
      try { mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
      syncDir(parent);
    }
    check(lstatSync(dir).isDirectory(), 'Unsafe automation directory');
  }
  return dir;
}

// Leading dot keeps this out of T01's job namespace (including a job named "budget").
function file(dir) {
  const path = join(dir, '.budget.json');
  const stat = lstatSync(path, { throwIfNoEntry: false });
  check(!stat || (stat.isFile() && stat.nlink === 1), 'Unsafe budget file');
  return path;
}

function load(dir) {
  const path = dir && file(dir);
  if (!path || !lstatSync(path, { throwIfNoEntry: false })) {
    return {
      schema_version: 1, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      slots: 1, paused: false, daily_cap: null, retry_at: null, schedules: [], calls: [],
    };
  }
  let record;
  try { record = JSON.parse(readFileSync(path, 'utf8')); } catch { throw new Error('Unreadable automation budget'); }
  check(record?.schema_version === 1, 'Unsupported budget schema');
  const { checksum, ...state } = record;
  check(digest(JSON.stringify(state)) === checksum, 'Corrupt automation budget');
  check(typeof state.paused === 'boolean' && positive(state.slots) && state.slots <= 20
    && (state.daily_cap === null || positive(state.daily_cap))
    && (state.retry_at === null || positive(state.retry_at))
    && typeof state.timezone === 'string' && Array.isArray(state.calls)
    && Array.isArray(state.schedules) && state.schedules.every(s => id(s.schedule_id)
      && s.accept_costs === true && positive(s.round_cap) && validSteps(s.steps)));
  return state;
}

async function transaction(dataRoot, change) {
  const dir = directory(dataRoot, true);
  const lock = await acquireDirLock(join(dir, '.budget.lock'), {
    timeoutMs: 5000, retryMs: 10, staleMs: 30_000,
  });
  try {
    const state = load(dir);
    const save = () => {
      const checksum = digest(JSON.stringify(state));
      writeFileAtomic(file(dir), `${JSON.stringify({ ...state, checksum })}\n`, { mode: 0o600 });
      syncDir(dir);
    };
    return change(state, save);
  } finally {
    releaseOrWarn(lock);
  }
}

function summary(state, now = Date.now()) {
  // Pin the root's original time zone; launchd and a terminal can disagree on TZ.
  const day = new Intl.DateTimeFormat('sv-SE', {
    timeZone: state.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
  const today = state.calls.filter(call => call.day === day);
  const active = state.calls.filter(call => call.status === 'running').length;
  const total = field => today.some(call => call.usage[field] === null) ? null
    : today.reduce((sum, call) => sum + call.usage[field], 0);
  return {
    ...state, day, used: today.length, active,
    remaining: state.daily_cap === null ? null : Math.max(0, state.daily_cap - today.length),
    tokens: total('tokens'), cost_usd: total('cost_usd'),
  };
}

/** Read-only snapshot. Neither this nor a cost estimate is permission to start. */
export function readBudget({ dataRoot }) {
  return summary(load(directory(dataRoot)));
}

export async function configureBudget({ dataRoot, daily_cap, slots, paused }) {
  check(daily_cap !== undefined || slots !== undefined || paused !== undefined, 'Missing budget settings');
  check(daily_cap === undefined || positive(daily_cap), 'Expected a positive daily cap');
  check(slots === undefined || (positive(slots) && slots <= 20), 'Expected 1–20 slots');
  check(paused === undefined || typeof paused === 'boolean', 'Invalid pause setting');
  return transaction(dataRoot, (state, save) => {
    if (daily_cap !== undefined) state.daily_cap = daily_cap;
    if (slots !== undefined) state.slots = slots;
    if (paused !== undefined) state.paused = paused;
    save();
    return summary(state);
  });
}

/** The only opt-in. Changing limits never creates a grant or clears past usage. */
export async function authorizeSchedule({ dataRoot, schedule_id, steps, round_cap, accept_costs }) {
  check(accept_costs === true, 'Explicit acceptance of model costs required');
  check(id(schedule_id) && validSteps(steps) && positive(round_cap), 'Invalid schedule grant');
  const grant = { schedule_id, steps: [...steps], round_cap, accept_costs };
  return transaction(dataRoot, (state, save) => {
    check(positive(state.daily_cap), 'Set the shared daily cap first');
    state.schedules = state.schedules.filter(s => s.schedule_id !== schedule_id);
    state.schedules.push(grant);
    save();
    return grant;
  });
}

export async function revokeSchedule({ dataRoot, schedule_id }) {
  check(id(schedule_id), 'Invalid schedule ID');
  return transaction(dataRoot, (state, save) => {
    state.schedules = state.schedules.filter(s => s.schedule_id !== schedule_id);
    save();
  });
}

function denied(state, request, snapshot, now) {
  const { source, schedule_id, round_id, step, job_id, attempt_id, billing, planUsage, signal } = request;
  if (signal?.aborted) return 'cancelled';
  if (state.paused) return 'paused';
  if (source === 'scheduled') {
    const grant = state.schedules.find(s => s.schedule_id === schedule_id);
    if (!grant || !state.daily_cap || !id(round_id)) return 'not_authorized';
    if (!grant.steps.includes(step)) return 'step_not_allowed';
    if (step === 'evaluate') {
      const jobs = new Set(state.calls.filter(c => c.schedule_id === schedule_id
        && c.round_id === round_id && c.step === 'evaluate').map(c => c.job_id));
      if (!jobs.has(job_id) && jobs.size >= grant.round_cap) return 'round_limit';
    }
  } else if (source !== 'manual' || schedule_id != null || round_id != null) {
    return 'not_authorized';
  }
  if (state.calls.some(c => c.job_id === job_id && c.attempt_id === attempt_id)) return 'duplicate_attempt';
  if (state.retry_at > now) return 'rate_limited';
  if (snapshot.remaining === 0) return 'daily_limit';
  if (snapshot.active >= state.slots) return 'no_slot';
  if (billing === 'subscription') {
    const rows = planUsage?.rows;
    if (!Array.isArray(rows) || !rows.length
        || ![...rows].every(r => Number.isFinite(r?.percent) && r.percent >= 0)) return 'plan_unknown';
    if (rows.some(r => r.percent >= 100)) return 'plan_exhausted';
  } else if (billing !== 'metered') return 'billing_unknown';
  return null;
}

/** Advisory preflight before claiming T02 work. Only reserveCall can dispatch. */
export function checkBudget(request) {
  check(id(request.job_id) && MODEL_STEPS.includes(request.step), 'Invalid model invocation');
  const state = load(directory(request.dataRoot));
  const now = Date.now();
  const reason = denied(state, request, summary(state, now), now);
  return reason ? { ok: false, reason } : { ok: true };
}

/**
 * Use handle.dispatch for a T02 job; standalone callers have no T01 job.
 * launch(call_id) MUST synchronously dispatch one child, not enqueue work.
 * It runs after durable reservation but before unlocking, so pause/revoke
 * cannot commit between admission and dispatch. Its return value (possibly
 * a Promise) is passed through as result without holding the lock to await it.
 * Always finishCall after child close, including failure and cancellation.
 */
export async function reserveCall({ ...request }, launch, permit) {
  const { dataRoot, job_id, attempt_id, step, source, schedule_id, round_id, evaluationSections } = request;
  check(id(job_id) && id(attempt_id) && MODEL_STEPS.includes(step), 'Invalid model invocation');
  check(typeof launch === 'function', 'Synchronous launch callback required');
  const options = parseEvaluationOptions(evaluationSections);
  check(options.ok && (step === 'evaluate' || evaluationSections === undefined), 'Invalid evaluation scope');
  return transaction(dataRoot, (state, save) => {
    if (permit) {
      // The lease could have expired while waiting for the shared slot lock.
      assertDispatch(permit);
      check(!state.calls.some(c => c.job_id === job_id && c.attempt_id === attempt_id),
        'Automation attempt already dispatched');
    }
    const now = Date.now();
    const snapshot = summary(state, now);
    const reason = denied(state, request, snapshot, now);
    if (reason) return { ok: false, reason };
    const job = readJob({ dataRoot, job_id });
    if (job && ['cancelled', 'paused', 'needs_check', 'needs_input'].includes(job.status)) {
      return { ok: false, reason: job.status };
    }
    const version = step === 'evaluate' && job ? inputVersion(step, job.inputs) : null;
    if (step === 'evaluate' && (job?.verified.evaluate || state.calls.some(c => c.job_id === job_id
        && c.step === step && (!version || !c.version || c.version === version)
        && ['done', 'unknown', 'running'].includes(c.status)))) {
      return { ok: false, reason: 'already_evaluated_or_pending' };
    }
    if (job || permit) {
      check(permit && job?.status === 'running' && job.attempt_id === permit.attempt_id
        && job.revision === permit.revision && job_id === permit.job_id && dataRoot === permit.dataRoot
        && job.model_pending === (permit.review ? 'review' : step), 'Current automation claim required');
      if (permit.review) {
        // T05 is one T01 operation with a separate durable debit per child.
        // Only a completed predecessor in this exact chain permits another.
        const { index, previous } = permit.review;
        const parent = permit.attempt_id;
        const chain = state.calls.filter(c => c.job_id === job_id
          && (c.attempt_id === parent || c.parent_attempt_id === parent));
        check(index > 0 && index < 5 && index === chain.length && chain.at(-1).call_id === previous
          && attempt_id === `${parent}-${index}` && step === (index % 2 ? 'revise' : 'review')
          && chain.every(c => c.status === 'done' && c.source === source
            && c.schedule_id === (schedule_id ?? null) && c.round_id === (round_id ?? null)),
        'Invalid review continuation');
      } else check(attempt_id === permit.attempt_id, 'Current automation claim required');
    }
    const call = {
      call_id: randomUUID(), job_id, attempt_id, step, version, source,
      ...(permit?.review ? { parent_attempt_id: permit.attempt_id } : {}),
      schedule_id: schedule_id ?? null, round_id: round_id ?? null,
      ...(step === 'evaluate' && !options.full ? { evaluationSections: options.sections } : {}),
      day: snapshot.day, started_at: new Date(now).toISOString(), finished_at: null,
      status: 'running', usage: { tokens: null, cost_usd: null },
    };
    if (permit) assertDispatch(permit);
    state.calls.push(call);
    save();
    try {
      if (permit) assertDispatch(permit);
    } catch (error) {
      // A slow durable write can outlive a lease. Still under both locks,
      // and launch has not been entered, so no invocation could be billed.
      state.calls.pop();
      save();
      throw error;
    }
    try {
      return { ok: true, call_id: call.call_id, result: launch(call.call_id) };
    } catch (error) {
      call.status = 'unknown';
      call.finished_at = new Date().toISOString();
      save();
      throw error;
    }
  });
}

/** No refunds: a failed, cancelled or uncertain invocation can still be billed. */
export async function finishCall({ dataRoot, call_id, status, usage, retry_at }) {
  check(id(call_id) && terminal.includes(status), 'Invalid call completion');
  check(retry_at == null || positive(retry_at), 'Expected retry_at in epoch milliseconds');
  return transaction(dataRoot, (state, save) => {
    const call = state.calls.find(c => c.call_id === call_id);
    check(call, 'Unknown model call');
    if (call.status !== 'running') return call;
    const now = Date.now();
    call.status = status;
    call.finished_at = new Date(now).toISOString();
    call.usage = {
      tokens: positive(usage?.tokens) ? usage.tokens : null,
      cost_usd: Number.isFinite(usage?.cost_usd) && usage.cost_usd >= 0 ? usage.cost_usd : null,
    };
    if (status === 'rate_limited' || retry_at != null) {
      state.retry_at = Math.max(state.retry_at ?? 0, retry_at ?? now + 60_000);
    }
    save();
    return call;
  });
}

/** Use the Web median estimator with local calls + older T01 attempts, once each. */
export function estimateCost({ dataRoot, step, count = 1, evaluationSections }) {
  check(MODEL_STEPS.includes(step) && positive(count) && parseEvaluationOptions(evaluationSections).ok);
  const { calls } = readBudget({ dataRoot });
  const seen = new Set(calls.map(c => `${c.job_id}:${c.attempt_id}`));
  const samples = calls.filter(c => c.status === 'done');
  for (const job of listJobs({ dataRoot })) {
    for (const attempt of job.attempts) {
      if (attempt.model && attempt.finished_at && !attempt.error && attempt.usage
          && !seen.has(`${job.job_id}:${attempt.attempt_id}`)) samples.push(attempt);
    }
  }
  const estimate = estimateRunCost(samples.map(c => ({
    kind: c.step, status: 'done', startedAt: Date.parse(c.started_at),
    evaluationSections: c.evaluationSections, cost: { tokens: c.usage.tokens, usd: c.usage.cost_usd },
  })), step, count, evaluationSections);
  return { tokens: estimate.tokens ?? null, cost_usd: estimate.usd || null, samples: estimate.samples ?? 0 };
}
