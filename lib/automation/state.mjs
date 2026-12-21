/**
 * The snapshot is authoritative. Writers must await start before dispatch and
 * fence completions with BOTH the revision and attempt_id it returned. Never
 * retry a failed write blindly: it could have committed before an I/O failure.
 * Read again and recover using current inputs and trusted observations.
 */
import {
  appendFileSync, closeSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, readdirSync, realpathSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { acquireDirLock, releaseOrWarn } from '../dir-lock.mjs';
import { isPluginInstallCopy, UnsafeDataRootError } from '../../path-resolver.mjs';
import { writeFileAtomic } from '../../tracker-utils.mjs';
import {
  digest, inspectArtifacts, isDigest, staleSteps, STEPS, validExpected, validInputs, validVerified,
} from './recovery.mjs';

export { digest, inputDigests, inputVersion, postingFingerprint, staleSteps } from './recovery.mjs';

export const SCHEMA_VERSION = 1;
const reasons = ['create', 'start', 'budget_denied', 'complete', 'recover', 'fail', 'needs_input',
  'pause', 'resume', 'cancel', 'invalidate', 'questions'];
const nextSteps = {
  evaluate: ['evaluate'], track: ['merge_tracker', 'rebuild_addition'],
  cv: ['generate_cv', 'repair_index'], review: ['review_cv'], form: ['read_form'],
};
const failures = ['worker_failed', 'timed_out', 'rate_limited', 'outcome_unknown',
  'agency_confirmation', 'location_confirmation', 'salary_confirmation', 'confirmation_required'];
const reviewHolds = ['review_disabled', 'review_budget_denied', 'review_unavailable'];
const errors = [...failures, 'invalid_job', 'inputs_changed', 'artifact_unverified', 'report_missing',
  'report_changed', 'pdf_missing', 'render_unverified', 'review_unverified', 'form_unverified'];
const fields = [
  'schema_version', 'revision', 'job_id', 'fingerprint', 'step', 'next', 'status', 'attempt_id',
  'executor', 'report_num', 'inputs', 'expected', 'verified', 'attempts', 'error', 'model_pending',
  'created_at', 'updated_at', 'reason',
];

function check(condition, message = 'Invalid automation state') {
  if (!condition) throw new Error(message);
}

export function reviewBudgetDenied(reason) {
  return ['daily_limit', 'plan_exhausted', 'plan_unknown', 'no_slot', 'rate_limited'].includes(reason);
}

function identifier(id) {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{0,95}$/.test(id)
    && !/^(con|prn|aux|nul|com\d|lpt\d)$/.test(id);
}

function exact(object, keys) {
  return object && typeof object === 'object' && !Array.isArray(object)
    && Object.keys(object).length === keys.length && keys.every(k => Object.hasOwn(object, k));
}

function timestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString() === value;
}

function validUsage(usage) {
  return usage === null || (exact(usage, ['tokens', 'cost_usd'])
    && (usage.tokens === null || (Number.isSafeInteger(usage.tokens) && usage.tokens >= 0))
    && (usage.cost_usd === null || (Number.isFinite(usage.cost_usd) && usage.cost_usd >= 0)));
}

function validate(state, id) {
  check(state?.schema_version === SCHEMA_VERSION, 'Unsupported automation schema');
  check(exact(state, Object.hasOwn(state, 'scanner_key') ? [...fields, 'scanner_key'] : fields)
    && (state.scanner_key === undefined || isDigest(state.scanner_key))
    && state.job_id === id && identifier(id)
    && Number.isSafeInteger(state.revision) && state.revision > 0 && reasons.includes(state.reason)
    && isDigest(state.fingerprint) && Number.isSafeInteger(state.report_num) && state.report_num > 0
    && validExpected(state.expected, state.report_num) && validInputs(state.inputs)
    && timestamp(state.created_at) && timestamp(state.updated_at)
    && STEPS.includes(state.step) && validVerified(state));
  const { step, status, next, verified, attempts } = state;
  const active = ['running', 'queued', 'paused', 'needs_input'].includes(status);
  check(active || ['needs_check', 'cancelled', 'ready'].includes(status));
  check(active ? nextSteps[step].includes(next) : next === null);
  const reviewHeld = status === 'needs_input' && step === 'review' && reviewHolds.includes(state.error);
  check(status === 'needs_check' ? errors.includes(state.error) : reviewHeld || state.error === null);
  const firstMissing = STEPS.find(s => !verified[s] || (s === 'cv' && !verified.cv.indexed));
  const heldEvaluation = status === 'needs_check' && step === 'evaluate' && firstMissing === 'track';
  check(status === 'ready' ? !firstMissing && step === 'form'
    : status === 'cancelled' || heldEvaluation || firstMissing === step);
  if (active && step === 'cv') check(Boolean(verified.cv) === (next === 'repair_index'));
  check(Array.isArray(attempts) && attempts.length < state.revision);
  const last = attempts.at(-1);
  check(state.attempt_id === (last?.attempt_id ?? null) && state.executor === (last?.executor ?? null));
  check(new Set(attempts.map(a => a.attempt_id)).size === attempts.length);
  for (const a of attempts) {
    check(exact(a, ['attempt_id', 'executor', 'step', 'model', 'started_at', 'finished_at', 'usage', 'error'])
      && identifier(a.attempt_id) && identifier(a.executor) && STEPS.includes(a.step)
      && typeof a.model === 'boolean' && validUsage(a.usage) && timestamp(a.started_at)
      && (a.error === null || errors.includes(a.error))
      && (a === last && status === 'running' ? a.finished_at === null : timestamp(a.finished_at)));
  }
  if (status === 'running') check(last?.step === step && last.model === (state.model_pending !== null));
  check(state.model_pending === null || (STEPS.includes(state.model_pending)
    && ['running', 'needs_check', 'cancelled'].includes(status)));
  return state;
}

function syncDirectory(path) {
  if (process.platform === 'win32') return; // Windows does not open directories for fsync.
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
    if (create && !lstatSync(dir, { throwIfNoEntry: false })) {
      try { mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
      syncDirectory(parent);
    }
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (!stat && !create) return null;
    check(stat?.isDirectory(), 'Unsafe automation directory');
  }
  return dir;
}

function file(dir, id, suffix = '.json') {
  check(identifier(id), 'Invalid job_id');
  const path = join(dir, id + suffix);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  check(!stat || (stat.isFile() && stat.nlink === 1), 'Unsafe automation file');
  return path;
}

function load(dir, id) {
  const path = file(dir, id);
  let text;
  try { text = readFileSync(path, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  let record;
  try { record = JSON.parse(text); } catch { throw new Error('Corrupt automation snapshot'); }
  check(record?.schema_version === SCHEMA_VERSION, 'Unsupported automation schema');
  const { checksum, ...state } = record;
  check(checksum === digest(JSON.stringify(state)), 'Corrupt automation snapshot');
  return validate(state, id);
}

/** Missing jobs return null. Corrupt or unsupported jobs are never treated as new work. */
export function readJob({ dataRoot, job_id }) {
  check(identifier(job_id), 'Invalid job_id');
  const dir = directory(dataRoot);
  return dir && load(dir, job_id);
}

/** Read snapshots only, without loading events, personal files or artifact contents. */
export function listJobs({ dataRoot }) {
  const dir = directory(dataRoot);
  if (!dir) return [];
  return readdirSync(dir).filter(name => name.endsWith('.json') && identifier(name.slice(0, -5)))
    .sort().map(name => load(dir, name.slice(0, -5))).filter(Boolean);
}

function eventOf({ schema_version, job_id, attempt_id, revision, reason }) {
  return { schema_version, job_id, attempt_id, revision, reason };
}

function eventText(dir, id) {
  const path = file(dir, id, '.events.jsonl');
  try { return readFileSync(path, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return '';
    throw e;
  }
}

export function readEvents({ dataRoot, job_id }) {
  check(identifier(job_id), 'Invalid job_id');
  const dir = directory(dataRoot);
  if (!dir) return [];
  const byRevision = new Map();
  for (const line of eventText(dir, job_id).split('\n')) {
    if (!line) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; } // Torn append, never a progress signal.
    if (event?.schema_version === SCHEMA_VERSION && event.job_id === job_id
        && Number.isSafeInteger(event.revision) && event.revision > 0
        && (event.attempt_id === null || identifier(event.attempt_id)) && reasons.includes(event.reason)) {
      byRevision.set(event.revision, eventOf(event));
    }
  }
  return [...byRevision.values()];
}

function append(dir, state) {
  const path = file(dir, state.job_id, '.events.jsonl');
  appendFileSync(path, `${JSON.stringify(eventOf(state))}\n`, { mode: 0o600, flush: true });
}

async function mutate({ dataRoot, job_id }, change) {
  check(identifier(job_id), 'Invalid job_id');
  const dir = directory(dataRoot, true);
  const lock = await acquireDirLock(join(dir, `${job_id}.lock`), {
    timeoutMs: 5000, retryMs: 10, staleMs: 30_000,
  });
  try {
    const before = load(dir, job_id);
    const state = validate(await change(before), job_id);
    if (state === before) return before;
    // Catch up a crash between the last rename and audit append, without
    // ever replaying an event into the state machine.
    const log = eventText(dir, job_id);
    if (log && !log.endsWith('\n')) {
      appendFileSync(file(dir, job_id, '.events.jsonl'), '\n', { mode: 0o600 });
    }
    if (before && !log.trimEnd().endsWith(JSON.stringify(eventOf(before)))) append(dir, before);
    const checksum = digest(JSON.stringify(state));
    writeFileAtomic(file(dir, job_id), `${JSON.stringify({ ...state, checksum })}\n`, { mode: 0o600 });
    syncDirectory(dir);
    append(dir, state);
    syncDirectory(dir);
    return state;
  } finally {
    releaseOrWarn(lock);
  }
}

/**
 * Called under the T02 fence. Keep the snapshot locked through admission
 * and synchronous launch, not through the child's result. Only a definitive
 * pre-launch denial can clear model_pending; there is no rollback command.
 */
export async function dispatchAttempt(permit, options, launch) {
  const { dataRoot, job_id, revision, attempt_id } = permit;
  let result;
  await mutate({ dataRoot, job_id }, async before => {
    check(before?.status === 'running' && before.revision === revision
      && before.attempt_id === attempt_id, 'Stale automation claim');
    check(before.model_pending === before.step, 'Not a model attempt');
    const { reserveCall } = await import('./budget.mjs');
    result = await reserveCall({
      ...options, dataRoot, job_id, attempt_id, step: before.step,
    }, launch, permit);
    if (result.ok) return before;

    const state = structuredClone(before);
    const now = new Date().toISOString();
    Object.assign(state.attempts.at(-1), { model: false, finished_at: now });
    const held = state.step === 'review' && reviewBudgetDenied(result.reason);
    return { ...state, revision: revision + 1, status: held ? 'needs_input' : 'queued',
      error: held ? 'review_budget_denied' : null, model_pending: null,
      updated_at: now, reason: 'budget_denied' };
  });
  return result;
}

/** report_num is supplied by the allocator, never computed here. Paths are root-relative. */
export async function createJob({ dataRoot, job_id = randomUUID(), fingerprint, report_num, inputs, expected, scanner_key }) {
  return mutate({ dataRoot, job_id }, before => {
    check(!before, 'Automation job already exists');
    check(!Object.hasOwn(expected ?? {}, 'prior_cv'));
    const now = new Date().toISOString();
    return {
      schema_version: SCHEMA_VERSION, revision: 1, job_id, fingerprint, report_num,
      ...(scanner_key === undefined ? {} : { scanner_key }),
      step: 'evaluate', next: 'evaluate', status: 'queued', attempt_id: null, executor: null,
      inputs: structuredClone(inputs), expected: { report: null, capture: null, pdf: null, ...expected },
      verified: {}, attempts: [], error: null, model_pending: null,
      created_at: now, updated_at: now, reason: 'create',
    };
  });
}

/**
 * T06 owns only the two form inputs and the draft block. Keep its report
 * compare-and-swap inside the job fence; never accept a new evaluation, CV,
 * review or live-form proof from an answer. The caller holds the report lock.
 */
export async function syncFormQuestions({ dataRoot, job_id, revision, questions, answers, blocked }, editDraft) {
  return mutate({ dataRoot, job_id }, before => {
    check(before && before.revision === revision, 'Stale automation revision');
    check(before.step === 'form' && ['queued', 'needs_input', 'ready', 'paused'].includes(before.status)
      && before.verified.evaluate.score >= 4.5 && before.verified.review?.approved
      && isDigest(questions) && isDigest(answers) && typeof blocked === 'boolean',
      'Invalid form question transition');
    const state = structuredClone(before);
    state.inputs = { ...before.inputs, questions, answers };
    delete state.verified.form;
    if (editDraft) {
      state.verified.evaluate.sha256 = editDraft(before.verified.evaluate.sha256);
      const plan = inspectArtifacts({ dataRoot, state, inputs: state.inputs });
      check(plan.step === 'form' && !plan.error && plan.verified.evaluate.score === before.verified.evaluate.score,
        'Unverified form draft');
    }
    if (before.status !== 'paused') state.status = blocked ? 'needs_input' : 'queued';
    return { ...state, next: 'read_form', revision: revision + 1, reason: 'questions',
      updated_at: new Date().toISOString() };
  });
}

function invalidate(state, { inputs, fingerprint, report_num, expected }) {
  const stale = staleSteps(state.inputs, inputs);
  check(stale.length, 'Changed input snapshot required');
  check(!Object.hasOwn(expected ?? {}, 'prior_cv'));
  if (!validInputs(inputs)) {
    Object.assign(state, {
      step: 'evaluate', next: null, verified: {}, status: 'needs_check', error: 'inputs_changed',
    });
    return;
  }
  if (stale.includes('evaluate')) {
    // Old reports carry no candidate-version field. Never let the previous
    // reservation certify a new evaluation, even if the URL did not change.
    check(report_num !== state.report_num && report_num != null, 'Fresh reservation required');
    if (inputs.jd !== state.inputs.jd) {
      check(isDigest(fingerprint) && fingerprint !== state.fingerprint, 'Fresh posting identity required');
      state.fingerprint = fingerprint;
    }
    state.report_num = report_num;
    state.expected = { report: null, capture: null, pdf: null, ...expected };
  } else if (stale.includes('cv')) {
    const prior = state.verified.cv?.bundle_sha256 ?? state.expected.prior_cv;
    if (prior) {
      // Only the old publication fence survives invalidation, never approval.
      state.expected.prior_cv = prior;
    } else state.expected.pdf = expected?.pdf ?? null;
  }
  state.inputs = structuredClone(inputs);
  for (const step of stale) delete state.verified[step];
  if (STEPS.indexOf(stale[0]) <= STEPS.indexOf(state.step)) {
    const obsoleteHold = stale[0] === 'cv' && (state.step === 'form' || reviewHolds.includes(state.error));
    state.step = stale[0];
    state.next = nextSteps[state.step][0];
    if (state.status !== 'paused' && (state.status !== 'needs_input' || obsoleteHold)) state.status = 'queued';
    state.error = null;
  }
}

/**
 * Compare-and-swap command API. `start` takes executor and current inputs;
 * `complete` takes attempt_id, inputs, optional usage and observations.
 * `recover` is for a stopped owner, not a polling endpoint. `fail` records
 * a reason code only. No command accepts a caller-supplied success state.
 */
export async function updateJob(command) {
  const { dataRoot, job_id, revision, action } = command;
  return mutate({ dataRoot, job_id }, async before => {
    check(before, 'Automation job not found');
    if (action === 'cancel' && before.status === 'cancelled') return before;
    check(revision === before.revision, 'Stale automation revision');
    check(before.status !== 'cancelled', 'Cancelled automation job');
    const state = structuredClone(before);
    const now = new Date().toISOString();
    const allow = (...statuses) => check(statuses.includes(before.status), 'Invalid automation transition');
    const finish = () => {
      if (before.status !== 'running') return;
      if (!['recover', 'cancel'].includes(action)) {
        check(command.attempt_id === before.attempt_id, 'Stale automation attempt');
      }
      const attempt = state.attempts.at(-1);
      attempt.finished_at = now;
      attempt.usage = command.usage ? structuredClone(command.usage) : null;
      attempt.error = state.error;
    };
    switch (action) {
      case 'start': {
        allow('queued');
        check(!staleSteps(before.inputs, command.inputs).length, 'Stale automation inputs');
        // T02 may have replaced a GC'd reservation. Bind it in the start
        // CAS, retaining the job identity and all pre-dispatch denials.
        if (command.rebindReport != null) {
          check(before.step === 'evaluate' && !before.model_pending && !before.verified.evaluate
            && before.attempts.every(a => a.step === 'evaluate' && !a.model && !a.error && !a.usage),
          'Cannot rebind a dispatched evaluation');
          state.report_num = command.rebindReport;
        }
        if (before.next === 'generate_cv') {
          state.expected.pdf ??= command.pdf;
          check(state.expected.pdf, 'Expected PDF required before rendering');
        }
        const plan = inspectArtifacts({ dataRoot, state, inputs: command.inputs });
        check(plan.status === 'queued' && plan.next === before.next, 'Recover artifacts before starting');
        const model = ['evaluate', 'generate_cv', 'review_cv'].includes(before.next);
        state.attempt_id = randomUUID();
        state.executor = command.executor;
        state.status = 'running';
        state.model_pending = model ? state.step : null;
        state.attempts.push({
          attempt_id: state.attempt_id, executor: state.executor, step: state.step,
          model, started_at: now, finished_at: null, usage: null, error: null,
        });
        break;
      }
      case 'complete':
      case 'recover': {
        if (action === 'complete') allow('running');
        else allow('queued', 'running', 'needs_check', 'ready');
        const result = inspectArtifacts({
          dataRoot, state, inputs: command.inputs, observations: command.observations,
        });
        if (result.verified.cv) delete state.expected.prior_cv;
        if (state.model_pending && result.verified[state.model_pending]) state.model_pending = null;
        if (state.model_pending && !result.error) {
          Object.assign(result, { status: 'needs_check', error: 'outcome_unknown', next: null });
        }
        Object.assign(state, result);
        finish();
        break;
      }
      case 'fail':
        allow('running');
        check(failures.includes(command.error), 'Invalid failure code');
        Object.assign(state, { status: 'needs_check', error: command.error, next: null });
        finish();
        break;
      case 'pause':
        allow('queued');
        state.status = 'paused';
        break;
      case 'needs_input':
        if (before.status === 'needs_check') {
          // A later review debit can be refused after paid rounds. Never
          // clear an uncertain call or automatically requeue its parent.
          check(before.step === 'review' && before.model_pending === 'review' && before.error === 'worker_failed'
            && command.error === 'review_budget_denied' && command.attempt_id === before.attempt_id,
          'Invalid review hold');
          const { readBudget } = await import('./budget.mjs');
          const chain = readBudget({ dataRoot }).calls.filter(c => c.job_id === job_id
            && (c.attempt_id === before.attempt_id || c.parent_attempt_id === before.attempt_id));
          check(chain.length > 0 && chain.length < 5 && chain.every(c => c.status === 'done'), 'Unresolved review');
          state.model_pending = null;
          state.next = 'review_cv';
        } else allow('queued');
        if (command.error != null) {
          check(state.step === 'review' && reviewHolds.includes(command.error), 'Invalid review hold');
          state.error = command.error;
        }
        state.status = 'needs_input';
        break;
      case 'resume':
        allow('paused', 'needs_input');
        if (state.error) {
          check(command.manualChoice === true && state.step === 'review', 'Explicit review choice required');
          state.error = null;
        }
        state.status = 'queued';
        break;
      case 'cancel':
        Object.assign(state, { status: 'cancelled', next: null, error: null });
        finish();
        break;
      case 'invalidate':
        allow('queued', 'needs_check', 'ready', 'paused', 'needs_input');
        check(!state.model_pending, 'Resolve uncertain model outcome first');
        invalidate(state, command);
        break;
      default:
        throw new Error('Unknown automation action');
    }
    return { ...state, revision: revision + 1, updated_at: now, reason: action };
  });
}
