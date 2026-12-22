/** Job state comes from T01 snapshots, never events or a second job store. */
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireDirLock, releaseOrWarn } from '../dir-lock.mjs';
import { resolveInsideProject } from '../../apply-scope.mjs';
import { writeFileAtomic } from '../../tracker-utils.mjs';
import { scrub } from '../../web/src/lib/report/scrub.mjs';
import { readBudget } from './budget.mjs';
import { digest, inputVersion, listJobs, readJob, updateJob } from './state.mjs';
import { inspectArtifacts, isDigest, STEPS } from './recovery.mjs';
import { runRehearsal } from './rehearsal.mjs';

export class OverviewError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.status = status;
  }
}

function conflict() {
  throw new OverviewError('review-again', 409);
}

function versionOf(state) {
  const { job_id, created_at, fingerprint, report_num, inputs, verified } = state;
  const evaluation = verified.evaluate;
  return digest(JSON.stringify([job_id, created_at, fingerprint, report_num, inputs.jd,
    evaluation?.version, evaluation?.sha256, evaluation?.score]));
}

function specificReason(reason) {
  if (typeof reason !== 'string' || reason.length > 500 || /[\p{Cc}\p{Cf}]/u.test(reason)) return false;
  const letters = reason.toLowerCase().match(/\p{L}/gu) ?? [];
  return letters.length >= 6 && new Set(letters).size >= 4
    && (/\p{Script=Han}/u.test(reason) || /\p{L}\s+\p{L}/u.test(reason));
}

function lowFit(state) {
  return state.verified.evaluate?.score < 4 && state.step !== 'evaluate';
}

// An immutable decision, not an alternative status. A different posting, report,
// JD, evaluation input or job (including reusing a job_id) has a different key.
function decisionPath(dataRoot, version) {
  return join(dataRoot, 'data', 'automation', `.low-fit-${version}.json`);
}

function decisionTime(dataRoot, state, version) {
  const path = decisionPath(dataRoot, version);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8192) throw new Error('Unsafe low-fit decision');
  const record = JSON.parse(readFileSync(path, 'utf8'));
  if (record?.version !== version || record.job_id !== state.job_id || record.fingerprint !== state.fingerprint
      || record.jd !== state.inputs.jd || record.report_num !== state.report_num || !specificReason(record.reason)
      || typeof record.at !== 'string' || new Date(record.at).toISOString() !== record.at) {
    throw new Error('Invalid low-fit decision');
  }
  return record.at;
}

function eligible(state) {
  return lowFit(state) && ['paused', 'queued', 'needs_input'].includes(state.status);
}

function reportCurrent(dataRoot, state) {
  const plan = inspectArtifacts({ dataRoot, state, inputs: state.inputs });
  return !plan.error && plan.verified.evaluate?.sha256 === state.verified.evaluate.sha256;
}

/** Manual low-fit gate ONLY. Never grants scheduling, validity, review or form permissions. */
export function hasLowFitOverride({ dataRoot, state, source }) {
  if (source !== 'manual') return false;
  const current = readJob({ dataRoot, job_id: state.job_id });
  if (!current || current.revision !== state.revision || !eligible(current)) return false;
  const version = versionOf(current);
  return version === versionOf(state) && Boolean(decisionTime(dataRoot, current, version))
    && reportCurrent(dataRoot, current);
}

function controls(dataRoot, state, approved) {
  const actions = [];
  if (state.status === 'queued') actions.push('pause');
  // Do not promote needs_input or needs_check. T02 alone can fence a live writer.
  if (state.status === 'paused' && (!lowFit(state) || approved)) actions.push('resume');
  if (['queued', 'paused', 'needs_input', 'needs_check'].includes(state.status)) actions.push('cancel');
  if (state.status === 'running') {
    const lease = join(dataRoot, 'data', 'automation', `${state.job_id}.lease`);
    if (lstatSync(lease, { throwIfNoEntry: false })?.isFile()) actions.push('cancel');
  }
  if (eligible(state) && !approved) actions.push('override');
  return actions;
}

// Visibility is intentionally cheap. Only the continuation endpoint can turn
// a fresh, confirmed selection into work, after rechecking the actual files.
function continuation(state, approved) {
  if (!state.verified.track || (lowFit(state) && !approved)) return null;
  if (state.status === 'needs_input' && state.next === 'review_cv' && state.error) return 'continue_cv';
  if (state.status !== 'queued') return null;
  if (['generate_cv', 'review_cv'].includes(state.next)) return 'continue_cv';
  if (state.next === 'read_form' && state.verified.evaluate.score >= 4.5 && state.verified.review?.approved
      && state.inputs.questions !== digest('') && state.inputs.questions !== digest('[]')
      && state.inputs.answers !== digest('')) return 'reopen_form';
  return null;
}

export function continuationJob({ dataRoot }, command) {
  const { action, job_id, revision, version } = command ?? {};
  const consent = action === 'continue_cv' ? 'accept_costs' : 'confirm_reopen';
  if (!['continue_cv', 'reopen_form'].includes(action) || command[consent] !== true
      || Object.keys(command).length !== 5 || !isDigest(version)
      || !Number.isSafeInteger(revision) || revision < 1
      || typeof job_id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,95}$/.test(job_id)) {
    throw new OverviewError('invalid-action');
  }
  const state = readJob({ dataRoot, job_id });
  if (!state || state.revision !== revision || versionOf(state) !== version) conflict();
  const approved = lowFit(state) && decisionTime(dataRoot, state, version);
  if (continuation(state, approved) !== action) conflict();
  const plan = inspectArtifacts({ dataRoot, state, inputs: state.inputs });
  if (plan.error || plan.next !== state.next || !plan.verified.track
      || plan.verified.evaluate.sha256 !== state.verified.evaluate.sha256) conflict();
  return state;
}

// One bounded receipt, not a queue. T04 identifiers can be URLs, and matches
// contain resume-derived terms. Neither belongs in this file or the response.
const selectionRows = 100;
export const SELECTION_REASONS = Object.freeze([
  'invalid_url', 'duplicate', 'seen', 'blacklisted', 'title', 'location', 'requirements',
  'agency_confirmation', 'conditions_pending', 'compensation', 'country_eligibility', 'visa',
  'content', 'experience', 'unidentified', 'unconfirmed', 'unscorable', 'closed', 'pending',
  'stale', 'guard_failed', 'jd_unavailable',
]);

function selectionPath(dataRoot) {
  return resolveInsideProject(dataRoot, 'data/automation/.selection.json');
}

function postingLabel(value) {
  if (typeof value !== 'string' || value.length > 160 || /[\p{Cc}\p{Cf}]|:\/\/|@/u.test(value)
      || scrub(value) !== value) return '';
  return value.trim();
}

function identity(row) {
  return { title: postingLabel(row.title), company: postingLabel(row.company) };
}

function rankedRow(row) {
  const { score, basis, firstSeen } = row;
  return {
    ...identity(row),
    score: Number.isInteger(score) && score >= 0 && score <= 100 ? score : null,
    basis: ['skills', 'title'].includes(basis) ? basis : null,
    firstSeen: typeof firstSeen === 'string' && /^\d{4}-\d\d-\d\d$/.test(firstSeen) ? firstSeen : null,
  };
}

function blockedRow(row) {
  return { ...identity(row), reason: SELECTION_REASONS.includes(row.reason) ? row.reason : 'unconfirmed' };
}

/** Called after the scheduler's budget check has validated the automation directory. */
export function recordSelection({ dataRoot, offers, selection, limit, constraint }) {
  const { selected, deferred, blocked } = selection;
  const source = new Map(offers.map(offer => [typeof offer.url === 'string' ? offer.url.trim() : '', offer]));
  const rank = rows => rows.slice(0, selectionRows).map(row => rankedRow({
    title: row.title, company: row.company, score: row.match?.score, basis: row.match?.basis,
    firstSeen: row.firstSeen,
  }));
  const receipt = {
    at: new Date().toISOString(), limit, constraint,
    totals: { selected: selected.length, deferred: deferred.length, blocked: blocked.length },
    selected: rank(selected), deferred: rank(deferred),
    blocked: blocked.slice(0, selectionRows).map(({ url, reason }) => blockedRow({ ...source.get(url), reason })),
  };
  writeFileAtomic(selectionPath(dataRoot), `${JSON.stringify(receipt)}\n`, { mode: 0o600 });
}

function latestSelection(dataRoot) {
  try {
    const path = selectionPath(dataRoot);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.nlink !== 1 || stat.size > 512 * 1024) return null;
    const record = JSON.parse(readFileSync(path, 'utf8'));
    const { at, limit, constraint, selected, deferred, blocked } = record;
    if (new Date(at).toISOString() !== at || !Number.isSafeInteger(limit) || limit < 1
        || !['round_limit', 'daily_limit'].includes(constraint)) return null;
    const totals = {};
    for (const key of ['selected', 'deferred', 'blocked']) {
      const count = record.totals[key];
      if (!Number.isSafeInteger(count) || count < 0 || !Array.isArray(record[key])
          || record[key].length !== Math.min(count, selectionRows)) return null;
      totals[key] = count;
    }
    return { at, limit, constraint, totals, selected: selected.map(rankedRow),
      deferred: deferred.map(rankedRow), blocked: blocked.map(blockedRow) };
  } catch {
    // A damaged optional receipt must not hide current jobs or their controls.
    return null;
  }
}

function metrics({ job_id, attempts }, now, ledger) {
  const steps = new Map();
  for (const attempt of attempts) {
    const { step, started_at, finished_at, model, attempt_id } = attempt;
    const item = steps.get(step) ?? { step, ms: 0, calls: 0, cost_usd: null, unpriced: 0 };
    item.ms += Math.max(0, (finished_at ? Date.parse(finished_at) : now) - Date.parse(started_at));
    // T05's parent spans the entire review loop. Count its elapsed time once,
    // Only legacy IDs predate the ledger. A T02 claim is not a launch.
    const calls = ledger.get(`${job_id}:${attempt_id}`) ?? (model && !isDigest(job_id) ? [attempt] : []);
    for (const { usage } of calls) {
      item.calls++;
      if (!Number.isFinite(usage?.cost_usd) || usage.cost_usd < 0) item.unpriced++;
      else item.cost_usd = (item.cost_usd ?? 0) + usage.cost_usd;
    }
    steps.set(step, item);
  }
  return STEPS.filter(step => steps.has(step)).map(step => steps.get(step));
}

const order = ['needs_input', 'needs_check', 'running', 'queued', 'paused', 'ready', 'cancelled'];

export function readOverview({ dataRoot }) {
  const reminders = new Map();
  const now = Date.now();
  const ledger = Map.groupBy(readBudget({ dataRoot }).calls,
    call => `${call.job_id}:${call.parent_attempt_id ?? call.attempt_id}`);
  const jobs = listJobs({ dataRoot }).map(state => {
    const { job_id, revision, status, step, report_num, verified, fingerprint, inputs, error } = state;
    const version = versionOf(state);
    const approved_at = lowFit(state) ? decisionTime(dataRoot, state, version) : null;
    const actions = controls(dataRoot, state, approved_at);
    const reason = error ?? (status === 'needs_input' ? 'needs_input' : actions.includes('override') ? 'low_fit' : null);
    if (reason) {
      const id = digest(JSON.stringify([fingerprint, reason, inputVersion(step, inputs)]));
      if (!reminders.has(id)) reminders.set(id, { id, job_id, reason });
    }
    return {
      job_id, revision, status, step, report_num, version, actions, approved_at, error,
      continuation: continuation(state, approved_at),
      score: verified.evaluate?.score ?? null, has_report: Boolean(verified.track),
      metrics: metrics(state, now, ledger),
    };
  });
  jobs.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || b.report_num - a.report_num);
  const selection = latestSelection(dataRoot);
  return { jobs, reminders: [...reminders.values()], ...(selection && { selection }) };
}

// Row numbers are mutable. Inspect only the selected job on navigation, not
// every report on every poll. Later CV/form failures don't invalidate a match.
export function resolveOverviewReport({ dataRoot, job_id, version }) {
  if (typeof job_id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,95}$/.test(job_id) || !isDigest(version)) return null;
  const state = readJob({ dataRoot, job_id });
  if (!state?.verified.track || versionOf(state) !== version) return null;
  const { verified } = inspectArtifacts({ dataRoot, state, inputs: state.inputs });
  if (!verified.track || verified.evaluate.sha256 !== state.verified.evaluate.sha256) return null;
  return { tracker_num: verified.track.tracker_num, sha256: verified.evaluate.sha256 };
}

function requireCurrent(dataRoot, command) {
  const { job_id, revision, version, action } = command;
  const state = readJob({ dataRoot, job_id });
  if (!state || state.revision !== revision || versionOf(state) !== version) conflict();
  const approved = lowFit(state) && decisionTime(dataRoot, state, version);
  if (!controls(dataRoot, state, approved).includes(action)) conflict();
  if ((action === 'override' || (action === 'resume' && approved)) && !reportCurrent(dataRoot, state)) conflict();
  return state;
}

export async function overviewAction({ dataRoot }, command) {
  const invalid = () => { throw new OverviewError('invalid-action'); };
  if (!command || typeof command !== 'object' || Array.isArray(command)) invalid();
  const { action, job_id, revision, version, reason } = command;
  const keys = Object.keys(command);
  if (action === 'rehearse' && keys.length === 1) {
    const { status, calls, artifacts } = await runRehearsal();
    return { status, calls: calls.length, reports: artifacts.reports.length, merged: artifacts.merged.length };
  }
  if (!['pause', 'resume', 'cancel', 'override'].includes(action)
      || keys.length !== (action === 'override' ? 5 : 4)
      || !isDigest(version) || !Number.isSafeInteger(revision) || revision < 1
      || typeof job_id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,95}$/.test(job_id)) invalid();
  if (action === 'override' && !specificReason(reason)) throw new OverviewError('specific-reason-required');
  const before = requireCurrent(dataRoot, command);
  if (action === 'override') {
    // Take the same lock as T01 and re-read *inside* it. Only one tab may
    // record the decision, even though it doesn't bump the job revision.
    const lock = await acquireDirLock(join(dataRoot, 'data', 'automation', `${job_id}.lock`), {
      timeoutMs: 5000, retryMs: 10, staleMs: 30_000,
    });
    try {
      const state = requireCurrent(dataRoot, command);
      const record = {
        version, job_id, fingerprint: state.fingerprint, jd: state.inputs.jd,
        report_num: state.report_num, reason: reason.trim(), at: new Date().toISOString(),
      };
      writeFileAtomic(decisionPath(dataRoot, version), `${JSON.stringify(record)}\n`, { mode: 0o600 });
    } finally { releaseOrWarn(lock); }
  } else {
    try {
      if (action === 'cancel' && before.status === 'running') {
        const { cancelWork } = await import('./claims.mjs');
        await cancelWork({ dataRoot, job_id, revision, attempt_id: before.attempt_id });
      } else {
        await updateJob({ dataRoot, job_id, revision, action });
      }
    } catch (error) {
      if (['Stale automation revision', 'Stale automation claim'].includes(error.message)) conflict();
      throw error;
    }
  }
  return { ok: true };
}
