/**
 * T02. Admission serializes legacy startup with T01's transition to running.
 * A separate per-job fence covers takeover, cancellation and the ENTIRE
 * artifact write, not just the final state CAS. Never run a model inside
 * commit; workers return data, and only the fenced coordinator publishes it.
 */
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  isPluginInstallCopy, resolveBatchStatePaths, resolveTrackerPath, resolveTrackerPathForWrite, UnsafeDataRootError,
} from '../../path-resolver.mjs';
import {
  formatReportNumber, releaseReportNumbers, reserveReportNumbers,
} from '../../reserve-report-num.mjs';
import { openTrackerTransaction, writeFileAtomic } from '../../tracker-utils.mjs';
import { acquireDirLock, releaseOrWarn } from '../dir-lock.mjs';
import { isMainModule } from '../is-main-module.mjs';
import { inspectArtifacts, isDigest, STEPS } from './recovery.mjs';
import {
  createJob, digest, dispatchAttempt, inputVersion, listJobs, postingFingerprint, readJob, staleSteps, updateJob,
} from './state.mjs';

const stat = path => lstatSync(path, { throwIfNoEntry: false });
const denied = (reason, state = null) => ({ claimed: false, reason, state });

// A snapshot, even one with matching IDs, is not evidence of a held fence.
const dispatches = new WeakMap();
const reviews = new WeakMap();
export function assertDispatch(permit) {
  const check = dispatches.get(permit);
  if (!check) throw new Error('Current automation claim required');
  check();
}

// Only the original live handle can start one T05 loop. A copied snapshot,
// a different data root or another loop cannot spend the same claim.
export function beginReview(handle, request) {
  return reviews.get(handle)?.(request);
}

function workspace(dataRoot) {
  if (!isAbsolute(dataRoot)) throw new Error('Absolute dataRoot required');
  dataRoot = realpathSync(dataRoot);
  if (isPluginInstallCopy(dataRoot)) throw new UnsafeDataRootError(dataRoot, 'dataRoot');
  let dir = dataRoot;
  for (const part of ['data', 'automation']) {
    dir = join(dir, part);
    try { mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (!stat(dir)?.isDirectory()) throw new Error('Unsafe automation directory');
  }
  return { dir, dataRoot };
}

function read(path) {
  const info = stat(path);
  if (!info) return null;
  if (!info.isFile() || info.nlink !== 1) throw new Error('Unsafe ownership file');
  return readFileSync(path, 'utf8');
}

function write(path, record) {
  writeFileAtomic(path, JSON.stringify(record), { mode: 0o600 });
}

async function locked(path, fn) {
  const lock = await acquireDirLock(path, { timeoutMs: 5000, retryMs: 10, staleMs: 30_000 });
  try { return await fn(); } finally { releaseOrWarn(lock); }
}

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid owner');
  try { process.kill(pid, 0); } catch (e) { return e.code !== 'ESRCH'; }
  return true;
}

// Only the runner writes its own bookkeeping. Older checkouts have no
// admission marker, so also consult the runner's PID file and batch rows.
function legacyConflict({ dir, dataRoot }, fingerprint, inputs) {
  if (stat(join(dir, 'legacy.owner'))) return 'legacy_busy';
  const files = process.env.CAREER_OPS_BATCH_STATE
    ? [resolve(process.env.CAREER_OPS_BATCH_STATE)] : resolveBatchStatePaths(dataRoot);
  for (const path of files) {
    if (stat(join(dirname(path), 'batch-runner.pid'))) return 'legacy_busy';
    for (const line of (read(path) ?? '').split(/\r?\n/)) {
      if (!line.trim() || line.startsWith('id\t')) continue;
      const [, url, status] = line.split('\t');
      if (!status || ['processing', 'rate_limited'].includes(status)) return 'legacy_busy';
      if (!['completed', 'skipped', 'needs_confirmation'].includes(status)) continue;
      if (/^https?:\/\//i.test(url) && postingFingerprint(url, inputs.jd) === fingerprint) {
        return 'legacy_result';
      }
    }
  }
  return null;
}

// Legacy inputs have URLs but no JD digest. Test each URL against the
// snapshot's own JD binding, regardless of how far downstream the job is.
function legacyResults(dataRoot) {
  const verified = listJobs({ dataRoot }).filter(job => job.verified.evaluate);
  if (!verified.length) return '';
  const matches = new Set();
  for (const line of readFileSync(0, 'utf8').split('\n')) {
    const [, url] = line.replace(/^\t+/, '').split(/\t+/);
    if (!/^https?:\/\//i.test(url) || matches.has(url)) continue;
    try {
      const target = url.replace(/\r$/, '');
      if (verified.some(job => postingFingerprint(target, job.inputs.jd) === job.fingerprint)) matches.add(url);
    } catch (e) {
      // Invalid job URLs cannot have a verified fingerprint. Leave their
      // existing handling to the runner, including scope and retry filters.
      if (!(e instanceof TypeError)) throw e;
    }
  }
  return [...matches].join('\n');
}

// A killed legacy runner may have orphaned writers. Never clear its marker
// merely because the shell PID vanished; a human must check before removal.
async function legacyGate(action, root, token) {
  const { dir, dataRoot } = workspace(root);
  const path = join(dir, 'legacy.owner');
  return locked(join(dir, '.admission.lock'), () => {
    if (action === 'legacy-enter') {
      if (stat(path)) throw new Error('Check legacy batch writers before clearing data/automation/legacy.owner');
      if (listJobs({ dataRoot }).some(job => job.status === 'running')) {
        throw new Error('Automation is running; batch cannot start');
      }
      const owner = randomUUID();
      write(path, { owner });
      return owner;
    }
    if (!token || JSON.parse(read(path))?.owner !== token) {
      throw new Error('Not the legacy batch owner');
    }
    if (action === 'legacy-results') return legacyResults(dataRoot);
    if (action !== 'legacy-exit') throw new Error('Invalid legacy batch action');
    unlinkSync(path);
  });
}

function context(root, job_id) {
  if (!isDigest(job_id)) throw new Error('Invalid claim id');
  const { dir, dataRoot } = workspace(root);
  const reportsDir = join(dataRoot, 'reports');
  const info = stat(reportsDir);
  if (info && !info.isDirectory()) throw new Error('Unsafe reports directory');
  const existing = resolveTrackerPath(dataRoot);
  const trackerPath = stat(existing) ? existing : resolveTrackerPathForWrite(dataRoot);
  const tracker = relative(dataRoot, trackerPath);
  if (isAbsolute(tracker) || tracker.startsWith('..')) throw new Error('Tracker outside dataRoot');
  return {
    dir, dataRoot, job_id, lease: join(dir, `${job_id}.lease`),
    fence: join(dir, `${job_id}.fence`), allocation: { rootDir: dataRoot, reportsDir, trackerPath },
  };
}

function sentinel(ctx, num) {
  return join(ctx.allocation.reportsDir, `${formatReportNumber(num)}-RESERVED.md`);
}

function reservation(ctx, num) {
  const token = JSON.parse(read(sentinel(ctx, num)))?.token;
  return typeof token === 'string' && token ? token : null;
}

function owns(token, lease) {
  return token && digest(token) === lease?.reservation;
}

// GC skips a live allocator PID, not a live automation lease. Transfer
// the sentinel under GC's tracker lock before starting in another process.
async function retain(ctx, num, pending) {
  const path = sentinel(ctx, num);
  const owner = JSON.parse(read(path));
  if (!owns(owner?.token, pending)) return false;
  if (owner.pid === process.pid) return true;
  const transaction = await openTrackerTransaction(ctx.allocation.trackerPath);
  try {
    const latest = JSON.parse(read(path));
    if (!owns(latest?.token, pending)) return false;
    write(path, { ...latest, pid: process.pid });
    return true;
  } finally { transaction.close(); }
}

async function bind(ctx) {
  const allocation = await reserveReportNumbers(1, ctx.allocation);
  const [report_num] = allocation;
  try {
    const pending = { report_num, reservation: digest(reservation(ctx, report_num)) };
    write(ctx.lease, pending);
    return pending;
  } catch (e) {
    await releaseReportNumbers(allocation, ctx.allocation);
    throw e;
  }
}

async function prepare(ctx, fingerprint, inputs, scanner_key) {
  if (stat(join(ctx.dir, `${ctx.job_id}.events.jsonl`))) throw new Error('Missing automation snapshot');
  let pending = JSON.parse(read(ctx.lease));
  if (pending && (pending.revision || !isDigest(pending.reservation))) {
    throw new Error('Unconfirmed report reservation');
  }
  if (!pending || !await retain(ctx, pending.report_num, pending)) pending = await bind(ctx);
  const { report_num } = pending;
  try {
    return await createJob({ ...ctx, fingerprint, inputs, report_num, scanner_key });
  } catch (e) {
    if (!readJob(ctx)) {
      const reservationToken = reservation(ctx, report_num);
      unlinkSync(ctx.lease);
      if (owns(reservationToken, pending)) {
        await releaseReportNumbers(report_num, { ...ctx.allocation, reservationToken });
      }
    }
    throw e;
  }
}

function owner(ctx, state) {
  const lease = JSON.parse(read(ctx.lease));
  if (lease?.revision !== state.revision || !Number.isSafeInteger(lease.expires)
      || (state.step === 'evaluate' && !isDigest(lease.reservation))) {
    throw new Error('Unknown automation owner');
  }
  return lease;
}

function current(ctx, { revision, attempt_id }) {
  const state = readJob(ctx);
  if (state?.status !== 'running' || state.revision !== revision || state.attempt_id !== attempt_id) {
    throw new Error('Stale automation claim');
  }
  return state;
}

function command(ctx, state, action, extra) {
  const { revision, attempt_id, inputs } = state;
  return updateJob({ dataRoot: ctx.dataRoot, job_id: ctx.job_id, revision, attempt_id, inputs, action, ...extra });
}

async function finish(ctx, state, action, extra) {
  const lease = owner(ctx, state);
  let reservationToken;
  if (state.step === 'evaluate') {
    reservationToken = reservation(ctx, state.report_num);
    if (!owns(reservationToken, lease)) {
      reservationToken = null;
      if (action !== 'cancel') {
        action = 'fail';
        extra = { error: 'outcome_unknown' };
      }
    }
  }
  const result = await command(ctx, state, action, extra);
  unlinkSync(ctx.lease);
  if (reservationToken) {
    await releaseReportNumbers(state.report_num, { ...ctx.allocation, reservationToken });
  }
  return result;
}

/** Cancel the displayed attempt, never a successor. Repeated cancellation is a no-op. */
export async function cancelWork({ dataRoot, job_id, revision, attempt_id }) {
  const ctx = context(dataRoot, job_id);
  return locked(ctx.fence, () => {
    const state = readJob(ctx);
    if (state?.status === 'cancelled' && state.attempt_id === attempt_id) return state;
    return finish(ctx, current(ctx, { revision, attempt_id }), 'cancel');
  });
}

function handle(ctx, state, leaseMs, manualOverride) {
  const reservedNum = formatReportNumber(state.report_num);
  const check = () => {
    current(ctx, state);
    const lease = owner(ctx, state);
    if (lease.pid !== process.pid || Date.now() >= lease.expires) throw new Error('Expired automation claim');
    if (lease.reservation && !owns(reservation(ctx, state.report_num), lease)) {
      throw new Error('Report reservation changed');
    }
    return lease;
  };
  const heartbeat = () => locked(ctx.fence, () => {
    write(ctx.lease, { ...check(), expires: Date.now() + leaseMs });
  });
  let index = 0, previous, reviewing = false;
  const dispatch = (options, launch, reviewStep) => locked(ctx.fence, async () => {
    const lease = check();
    if (reviewStep !== undefined) {
      if (!reviewing || index >= 5 || reviewStep !== (index % 2 ? 'revise' : 'review')) {
        throw new Error('Invalid review sequence');
      }
    } else if (index || reviewing) throw new Error('Automation attempt already dispatched');
    if (state.step === 'review' && state.verified.evaluate.score < 4
        && (!manualOverride || options.source !== 'manual')) throw new Error('Low-fit review not authorized');
    if (typeof launch !== 'function') throw new Error('Synchronous launch callback required');
    const { job_id, revision, attempt_id } = state;
    const permit = { dataRoot: ctx.dataRoot, job_id, revision, attempt_id };
    dispatches.set(permit, check);
    const start = id => {
      previous = id;
      index++;
      return launch(id);
    };
    let result;
    try {
      if (index) {
        // Keep the T01 parent pending until the final proof. A later
        // denial must not requeue that already-paid parent as unlaunched.
        const { reserveCall } = await import('./budget.mjs');
        permit.review = { index, previous };
        return await locked(join(ctx.dir, `${job_id}.lock`), () => reserveCall({
          ...options, dataRoot: ctx.dataRoot, job_id, step: reviewStep, attempt_id: `${attempt_id}-${index}`,
        }, start, permit));
      }
      result = await dispatchAttempt(permit, options, start);
    } finally {
      dispatches.delete(permit);
    }
    if (!result.ok) {
      clearTimeout(timer);
      // Return the allocation to the same pending binding used by prepare().
      // finish() would release the sentinel and strand the queued evaluation.
      if (lease.reservation) {
        write(ctx.lease, { report_num: state.report_num, reservation: lease.reservation });
      } else unlinkSync(ctx.lease);
    }
    return result;
  });
  let timer;
  function schedule() {
    timer = setTimeout(() => heartbeat().then(schedule, () => {}), Math.floor(leaseMs / 3));
    timer.unref();
  }
  schedule();
  const claim = {
    claimed: true, state: structuredClone(state), reservedNum, heartbeat,
    dispatch: (options, launch) => dispatch(options, launch),
    cancel: () => cancelWork({ ...ctx, ...state }).finally(() => clearTimeout(timer)),
    fail: (error, usage) => locked(ctx.fence, () => {
      check();
      clearTimeout(timer);
      return finish(ctx, state, 'fail', { error, usage });
    }),
    commit: (publish, { inputs = state.inputs, observations, usage } = {}) => locked(ctx.fence, async () => {
      check();
      clearTimeout(timer);
      // Recheck the plan as it stood before dispatch. If artifacts appeared
      // while the model ran, inspect them instead of overwriting them.
      const plan = inspectArtifacts({
        dataRoot: ctx.dataRoot, state: { ...state, model_pending: null }, inputs,
      });
      if (plan.status !== 'queued' || plan.next !== state.next) {
        return finish(ctx, state, 'recover', { inputs, observations, usage });
      }
      try {
        await publish({ reservedNum, state: structuredClone(state) });
      } catch (e) {
        await finish(ctx, state, 'recover', { inputs, observations, usage });
        throw e;
      }
      return finish(ctx, state, 'complete', { inputs, observations, usage });
    }),
  };
  if (state.step === 'review') reviews.set(claim, ({ dataRoot, job_id, jd, source }) => {
    if (index || reviewing || job_id !== state.job_id || realpathSync(dataRoot) !== ctx.dataRoot
        || jd !== state.inputs.jd || (state.verified.evaluate.score < 4
          && (!manualOverride || source !== 'manual'))) return null;
    check();
    reviewing = true;
    return {
      state: structuredClone(state),
      current() {
        try { check(); return true; } catch { return false; }
      },
      dispatch(step, options, launch) {
        if (source !== options.source) throw new Error('Review source changed');
        return dispatch(options, launch, step);
      },
    };
  });
  return claim;
}

/**
 * Call after preflight and authorization, immediately before dispatch.
 * One T01 snapshot per evaluation version; subsequent steps share its
 * report number. A contact/form edit must not buy another evaluation.
 * Returns {claimed:false, reason, state} or a live handle. Pass reservedNum
 * to persistEvaluation inside await handle.commit(async ({reservedNum}) => …).
 * For a model step use await handle.dispatch(budgetOptions, launch). The
 * handle supplies dataRoot, job_id, attempt_id and step. A budget denial
 * retires the handle; claim again later. On success finishCall on child close.
 */
export async function claimWork({
  dataRoot, inputs, fingerprint, scanner_key, step = 'evaluate', executor = 'worker', source, pdf, observations,
  leaseMs = 60_000,
}) {
  if (!isDigest(fingerprint) || !STEPS.includes(step) || !Number.isSafeInteger(leaseMs)
      || leaseMs < 30 || leaseMs > 86_400_000) throw new Error('Invalid automation claim');
  inputs = structuredClone(inputs);
  const job_id = digest(JSON.stringify([fingerprint, inputVersion('evaluate', inputs)]));
  const ctx = context(dataRoot, job_id);
  return locked(ctx.fence, () => locked(join(ctx.dir, '.admission.lock'), async () => {
    const conflict = legacyConflict(ctx, fingerprint, inputs);
    if (conflict) return denied(conflict);
    let state = readJob(ctx);
    if (!state) {
      if (step !== 'evaluate') return denied('not_ready');
      state = await prepare(ctx, fingerprint, inputs, scanner_key);
    }
    const stale = staleSteps(state.inputs, inputs);
    if (state.fingerprint !== fingerprint || stale.includes('evaluate')) {
      throw new Error('Automation identity mismatch');
    }
    if (state.status === 'running') {
      const previous = owner(ctx, state);
      if (alive(previous.pid) && Date.now() < previous.expires) return denied('busy', state);
      state = await finish(ctx, state, 'recover', { observations });
    }
    if (!['queued', 'ready'].includes(state.status)) return denied(state.status, state);
    if (stale.length) {
      state = await command(ctx, state, 'invalidate', { inputs });
    }
    let pending;
    if (state.step === 'evaluate') {
      pending = JSON.parse(read(ctx.lease));
      if (!isDigest(pending?.reservation)) return denied('reservation_unconfirmed', state);
      const num = pending.report_num ?? state.report_num;
      if (!await retain(ctx, num, pending)) {
        // A durable denial marks the attempt as non-model. Never buy a
        // second evaluation for an uncertain or previously launched one.
        if (step !== 'evaluate' || state.model_pending || state.verified.evaluate
            || state.attempts.some(a => a.step !== 'evaluate' || a.model || a.error || a.usage)) {
          return denied('reservation_unconfirmed', state);
        }
        pending = await bind(ctx);
      }
    }
    const report_num = pending?.report_num ?? state.report_num;
    // A recycled number may now hold someone else's report. start inspects
    // the replacement under the snapshot lock before accepting the binding.
    if (report_num === state.report_num) {
      const plan = inspectArtifacts({ dataRoot: ctx.dataRoot, state, inputs: state.inputs, observations });
      if (plan.status !== state.status || plan.next !== state.next) {
        state = await command(ctx, state, 'recover', { observations });
      }
    }
    if (state.status === 'needs_check') return denied(state.status, state);
    if (state.status !== 'queued' || state.step !== step) {
      return denied(state.verified[step] ? 'duplicate' : 'not_ready', state);
    }
    // T09 validates the exact queued revision (not a running model attempt).
    // Carry that decision only on this live handle, never to scheduled calls.
    let manualOverride = false;
    if (step === 'review' && state.verified.evaluate.score < 4) {
      if (executor === 'scheduled' || (source !== undefined && source !== 'manual')) return denied('low_fit', state);
      const { hasLowFitOverride } = await import('./overview.mjs');
      manualOverride = hasLowFitOverride({ dataRoot: ctx.dataRoot, state, source: 'manual' });
      if (!manualOverride) return denied('low_fit', state);
    }
    const lease = {
      revision: state.revision + 1, pid: process.pid, expires: Date.now() + leaseMs,
      report_num, reservation: step === 'evaluate' ? pending.reservation : null,
    };
    write(ctx.lease, lease);
    const rebindReport = report_num === state.report_num ? null : report_num;
    state = await command(ctx, state, 'start', { executor, pdf, rebindReport });
    return handle(ctx, state, leaseMs, manualOverride);
  }));
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`Usage: node lib/automation/claims.mjs legacy-enter <absolute-data-root>
       node lib/automation/claims.mjs legacy-results <absolute-data-root> <owner-token>
       node lib/automation/claims.mjs legacy-exit <absolute-data-root> <owner-token>`);
  } else {
    try {
      const token = await legacyGate(...args);
      if (token) process.stdout.write(token);
    } catch (e) {
      console.error(`Batch admission failed: ${e.message}`);
      process.exitCode = 1;
    }
  }
}
