/**
 * Private answer ledger. A question ID names one occurrence on one reviewed
 * application, not a label or a tracker row. Only explicit future grants are
 * suggestions outside those IDs. No browser request can register a form,
 * supply a model draft, choose a data root, or attest to a source.
 */
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, unlinkSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { isPluginInstallCopy } from '../../path-resolver.mjs';
import { parseReportFilename } from '../../check-jd-archive.mjs';
import { writeFileAtomic } from '../../tracker-utils.mjs';
import { parseDraftAnswersBlockH } from '../../application-answers.mjs';
import { JD_HEADING_RE } from '../jd-archive-section.mjs';
import { acquireDirLock, releaseOrWarn } from '../dir-lock.mjs';
import { digest, readJob, syncFormQuestions } from './state.mjs';
import { inspectArtifacts } from './recovery.mjs';
import { checkEvidence, STORY_BANK_SOURCE } from './evidence.mjs';
import { proposeMotivation } from './motivation.mjs';
import { handoffQuestion } from '../../web/src/lib/apply/handoff-gate.mjs';
import { MAX_QUESTIONS } from '../../web/src/lib/apply/questions.mjs';
import {
  mayShareQuestion, reusableQuestion, validReusableAnswer,
} from '../../web/src/lib/apply/reusable-question.mjs';

const hash = value => digest(JSON.stringify(value));
const duration = 90 * 86400_000;
const locks = { timeoutMs: 5000, retryMs: 10, staleMs: 30000 };
const scopes = ['once', 'batch', 'future'];
const validTime = t => typeof t === 'string' && Number.isFinite(Date.parse(t)) && new Date(t).toISOString() === t;

function requireInput(value, message = 'Invalid answer or selection.', status = 400) {
  if (!value) throw Object.assign(new Error(message), { questionStatus: status });
}

function current(value) {
  requireInput(value, 'Questions or saved answers changed. Reload first.', 409);
}

function safeFile(dir, name) {
  const file = join(dir, name);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('Unsafe answer file');
  return file;
}

function directory(dataRoot, create = false) {
  if (typeof dataRoot !== 'string' || !isAbsolute(dataRoot) || isPluginInstallCopy(dataRoot)) {
    throw new Error('Invalid answer root');
  }
  let dir = realpathSync(dataRoot);
  for (const name of ['data', 'confirmed-answers']) {
    dir = join(dir, name);
    if (create) {
      try { mkdirSync(dir, { mode: 0o700 }); } catch (err) { if (err.code !== 'EEXIST') throw err; }
    }
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (!stat && !create) return null;
    if (!stat?.isDirectory()) throw new Error('Unsafe answer directory');
  }
  return dir;
}

function readJson(dir, name) {
  if (!dir) return undefined;
  try { return JSON.parse(readFileSync(safeFile(dir, name), 'utf8')); } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

function readLedger(dir) {
  const record = readJson(dir, 'scoped.json');
  if (record === undefined) return { version: 1, revision: 0, jobs: [], grants: [] };
  const { checksum, ...data } = record ?? {};
  if (data.version !== 1 || !Number.isSafeInteger(data.revision) || data.revision < 1
      || !Array.isArray(data.jobs) || !Array.isArray(data.grants) || checksum !== hash(data)) {
    throw new Error('Damaged answer ledger');
  }
  return data;
}

async function transaction(dataRoot, work) {
  const dir = directory(dataRoot, true);
  const lock = await acquireDirLock(join(dir, 'scoped.lock'), locks);
  try {
    const data = readLedger(dir);
    function commit() {
      data.revision++;
      writeFileAtomic(safeFile(dir, 'scoped.json'),
        `${JSON.stringify({ ...data, checksum: hash(data) })}\n`, { mode: 0o600 });
    }
    return await work(data, commit, dir);
  } finally {
    releaseOrWarn(lock);
  }
}

function field(raw) {
  const { question, options = null, maxLength = null, type = null, hints = null } = raw;
  const canonical = reusableQuestion(question);
  requireInput(canonical && (maxLength === null || (Number.isSafeInteger(maxLength) && maxLength > 0))
    && (type === null || (['text', 'textarea', 'email', 'url', 'number', 'tel', 'date', 'select'].includes(type)
      && (type === 'select') === !!options))
    && (hints === null || (Array.isArray(hints) && hints.length <= 550
      && hints.every(text => text === '' || reusableQuestion(text))))
    && (options === null || (Array.isArray(options) && options.length && options.length <= 500
      && options.every(option => reusableQuestion(option)) && new Set(options).size === options.length)));
  const complete = !!type && !!hints && raw.options !== undefined && raw.maxLength !== undefined;
  return { ...handoffQuestion({ label: question, options, maxLength, type, hints }), canonical, complete };
}

function constraints({ options, maxLength, type, hints, complete }) {
  return { options, maxLength, type, hints, complete };
}

function sameConstraints(item, other) {
  return hash(constraints(item)) === hash(constraints(other));
}

function fits(item, answer) {
  return validReusableAnswer(item.canonical, answer)
    && (!item.options || item.options.includes(answer)) && (!item.maxLength || answer.length <= item.maxLength);
}

function active(grant, now) {
  return grant && !grant.revoked_at && validTime(grant.expires_at) && Date.parse(grant.expires_at) > now;
}

function grantFor(data, item, now) {
  return data.grants.find(g => g.id === item.grant_id && active(g, now)
    && g.targets.includes(item.id) && sameConstraints(item, g)
    && (g.question === item.canonical || g.scope === 'future') && fits(item, g.answer));
}

function grant(data, item, { scope = 'once', answer, expires_at, confirmed }, targets, now) {
  requireInput(confirmed === true && scopes.includes(scope) && fits(item, answer));
  requireInput(scope === 'once' ? targets.length === 1 : mayShareQuestion(item.canonical));
  const expiry = expires_at ?? new Date(now + duration).toISOString();
  requireInput(validTime(expiry) && Date.parse(expiry) > now, 'Choose a future expiry.');
  const record = { id: randomUUID(), question: item.canonical, ...constraints(item), answer, scope, targets,
    source: 'candidate', confirmed_at: new Date(now).toISOString(), expires_at: expiry, revoked_at: null };
  data.grants.push(record);
  return record;
}

function revoke(record, now) {
  record.revoked_at = new Date(now).toISOString();
  delete record.answer;
}

// Existing per-label files have no timestamp or expiry. They may be shown
// for manual confirmation but are never eligible for automatic matching.
function saved(data, dir, item, now) {
  const match = data.grants.findLast(g => g.question === item.canonical && g.scope === 'future');
  const legacyName = `${digest(item.canonical)}.json`;
  const legacy = !match ? readJson(dir, legacyName) : undefined;
  if (legacy !== undefined) {
    current(legacy?.question === item.canonical && validReusableAnswer(item.canonical, legacy.answer));
  }
  const value = active(match, now) ? match.answer : legacy?.answer;
  const version = match ? hash([match.id, match.revoked_at, !!value]) : legacy ? hash(legacy) : '';
  return { version, answer: fits(item, value) ? value : '', incompatible: !!value && !fits(item, value),
    expires_at: match?.expires_at ?? null, confirmed_at: match?.confirmed_at ?? null, legacy: !!legacy };
}

/** Manual lookup, explicit save for future applications, or revocation. */
export async function reusableAnswer({ dataRoot, request }) {
  const item = field(request);
  requireInput(mayShareQuestion(item.canonical), 'This question stays with this application.');
  if (request.action === 'lookup') {
    const dir = directory(dataRoot);
    return saved(readLedger(dir), dir, item, Date.now());
  }
  return transaction(dataRoot, async (data, commit, dir) => {
    const now = Date.now();
    requireInput(request.confirmed === true && ['save', 'forget'].includes(request.action));
    const previous = saved(data, dir, item, now);
    current(request.version === previous.version);
    const old = data.grants.findLast(g => g.question === item.canonical && g.scope === 'future');
    if (request.action === 'save') {
      requireInput(request.scope === 'future');
      grant(data, item, request, [], now);
    }
    if (old && !old.revoked_at) revoke(old, now);
    if (old) await refresh(dataRoot, data, old.targets, now, commit);
    else commit();
    if (previous.legacy) unlinkSync(safeFile(dir, `${digest(item.canonical)}.json`));
    return saved(data, dir, item, now);
  });
}

function bound(job, state) {
  return state?.step === 'form' && state.report_num === job.report_num && state.fingerprint === job.fingerprint
    && state.verified.review?.version === job.review && state.verified.cv.pdf_sha256 === job.pdf
    && state.verified.evaluate.score >= 4.5 && state.status !== 'cancelled'
    && state.created_at === job.created_at && state.verified.evaluate.sha256 === job.report_sha
    && state.inputs.questions === job.questions && job.answer_versions.includes(state.inputs.answers);
}

function groupKey(job, item) {
  return mayShareQuestion(item.canonical)
    ? hash([job.batch_id, item.canonical, constraints(item)]) : item.id;
}

function overview(dataRoot, data, now) {
  const groups = new Map();
  for (const job of data.jobs) {
    const state = readJob({ dataRoot, job_id: job.job_id });
    if (!bound(job, state) || !['needs_input', 'queued', 'ready'].includes(state.status)) continue;
    for (const item of job.items) {
      if ((item.draft && !item.report_only) || grantFor(data, item, now)) continue;
      const key = groupKey(job, item);
      if (!groups.has(key)) groups.set(key, { key, question: item.canonical,
        shareable: mayShareQuestion(item.canonical), items: [] });
      groups.get(key).items.push({ id: item.id, job_id: job.job_id, report_num: job.report_num,
        company: job.company, role: job.role, question: item.question, ...constraints(item),
        reason: item.grant_id ? 'expired_or_revoked' : item.reason });
    }
  }
  const grants = data.grants.filter(g => active(g, now) && g.targets.length).map(
    ({ id, question, scope, confirmed_at, expires_at, source, targets }) => ({
      id, question, scope, confirmed_at, expires_at, source,
      reports: data.jobs.filter(j => j.items.some(i => targets.includes(i.id))).map(j => j.report_num),
    }));
  return { revision: data.revision, groups: [...groups.values()], grants };
}

/** No saved answers, draft text or CV contents in the overview. */
export function questionOverview({ dataRoot }) {
  return overview(dataRoot, readLedger(directory(dataRoot)), Date.now());
}

function projection(job, data, now) {
  const fields = job.items.map(({ question, options, maxLength, type, hints }) =>
    ({ question, options, maxLength, type, hints }));
  const confirmations = [];
  const values = job.items.map(item => {
    const record = grantFor(data, item, now);
    confirmations.push(record?.id ?? null);
    const suggestion = item.report_only ? null : item.draft;
    return { question: item.question, answer: record?.answer ?? suggestion ?? '', confirmed: !!record };
  });
  return { questions: hash(fields), answers: hash([values, confirmations]), blocked: values.some(v => !v.answer), values };
}

// Recheck the exact T05 source versions between approval and handoff. In
// particular, a later "I don't know" must invalidate a previously read story.
function sourceDigest(dataRoot, source) {
  const parts = source.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || /[\\:]/.test(p))) return null;
  const file = parts.pop();
  let dir = dataRoot;
  for (const part of parts) {
    dir = join(dir, part);
    if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return null;
  }
  try { return digest(readFileSync(safeFile(dir, file))); } catch { return null; }
}

function sourcesCurrent(dataRoot, job) {
  return job.items.every(i => !i.draft || (i.sources?.length && i.sources.every(
    ({ source, version }) => version && sourceDigest(dataRoot, source) === version)));
}

/** Consumers must re-read this at handoff; stale inputs never yield a partial fill. */
export function answersForJob({ dataRoot, job_id, report, handoff = false }) {
  const data = readLedger(directory(dataRoot));
  return currentAnswers(data, { dataRoot, job_id, report, handoff });
}

// Keep the last projection and T01 publication under the same lock used by
// revokeAnswer. The lock order is always ledger -> job, never the reverse.
export async function withHandoffAnswers(key, publish) {
  return transaction(key.dataRoot, data => publish(currentAnswers(data, { ...key, handoff: true })));
}

function currentAnswers(data, { dataRoot, job_id, report, handoff }) {
  // The editor knows the actual report, not a job ID. Never use a tracker
  // row, a question label, or a marker in the report as proof of ownership.
  const number = report && parseReportFilename(report.name)?.reportNum;
  const matches = data.jobs.filter(j => report
    ? (j.prepared.name === report.name || j.report_num === number) && j.items.some(i => i.draft)
    : j.job_id === job_id);
  // Only an explicitly unmanaged report can use the legacy Block H reader.
  if (report && !matches.length) return undefined;
  if (matches.length !== 1) return null;
  const [job] = matches;
  if (report && (job_id !== undefined || job.prepared.name !== report.name || job.report_sha !== digest(report.text))) return null;
  if (handoff && (report || job.items.some(i => !i.complete))) return null;
  const state = readJob({ dataRoot, job_id: job.job_id });
  const pendingDraft = report && state?.status === 'needs_input' && job.items.some(i => i.report_only);
  if (!bound(job, state) || (!pendingDraft && !['queued', 'running', 'ready'].includes(state.status))) return null;
  const result = projection(job, data, Date.now());
  if ((result.blocked && !pendingDraft) || (handoff && result.values.some(v => !v.confirmed))
      || result.questions !== state.inputs.questions
      || result.answers !== state.inputs.answers || !sourcesCurrent(dataRoot, job)) return null;
  const plan = inspectArtifacts({ dataRoot, state, inputs: state.inputs });
  if (plan.error || plan.step !== 'form') return null;
  if (pendingDraft) return job.items.filter((i, index) => i.report_only && !result.values[index].confirmed)
    .map(i => ({ question: i.question, answer: i.draft, confirmed: false }));
  return report ? result.values.filter(value => !value.confirmed) : result.values;
}

async function refresh(dataRoot, data, selected, now, commit, accepting = false) {
  const pending = [];
  for (const job of data.jobs) {
    if (selected && !job.items.some(i => selected.includes(i.id))) continue;
    const state = readJob({ dataRoot, job_id: job.job_id });
    if (accepting) {
      current(bound(job, state) && ['queued', 'ready', 'needs_input'].includes(state.status));
      const plan = inspectArtifacts({ dataRoot, state, inputs: state.inputs });
      current(!plan.error && plan.step === 'form' && sourcesCurrent(dataRoot, job));
    } else if (!bound(job, state)) continue;
    const result = projection(job, data, now);
    if (state.inputs.answers === result.answers) continue;
    // Persist the before/after pair first. A crash midway through fan-out
    // can be resumed, but an unrelated input change is not overwritten.
    job.answer_versions = [state.inputs.answers, result.answers];
    if (['queued', 'ready', 'paused', 'needs_input'].includes(state.status)) {
      pending.push({ dataRoot, job_id: job.job_id, revision: state.revision, ...result });
    }
  }
  if (selected || pending.length) commit();
  const updated = [];
  for (const command of pending) {
    await syncFormQuestions(command);
    updated.push(command.job_id);
  }
  return updated;
}

/** Run on restart and before claiming work: expire grants or finish a fenced fan-out. */
export async function reconcileQuestions({ dataRoot }) {
  return transaction(dataRoot, async (data, commit) => {
    const recovered = [];
    for (const job of data.jobs) {
      const state = readJob({ dataRoot, job_id: job.job_id });
      if (state?.revision !== job.prepared.revision || state.created_at !== job.created_at
          || state.verified.evaluate?.sha256 !== job.prepared.before) continue;
      try {
        await commitCollection(dataRoot, data, job, state, commit, true);
        recovered.push(job.job_id);
      } catch (err) {
        // A stale report or proof cannot be replayed, but is local to this job.
        if (err.questionStatus !== 409) throw err;
      }
    }
    return recovered.concat(await refresh(dataRoot, data, null, Date.now(), commit));
  });
}

export async function answerQuestions({ dataRoot, revision, selected, ...request }) {
  return transaction(dataRoot, async (data, commit) => {
    const now = Date.now();
    current(data.revision === revision);
    requireInput(Array.isArray(selected) && selected.length > 0 && new Set(selected).size === selected.length);
    const group = overview(dataRoot, data, now).groups.find(g => g.items.some(i => i.id === selected[0]));
    current(group && selected.every(id => group.items.some(i => i.id === id)));
    const items = data.jobs.flatMap(j => j.items).filter(i => selected.includes(i.id));
    requireInput(items.every(item => fits(item, request.answer)));
    if (request.scope === 'future') {
      current(!data.grants.some(g => g.scope === 'future' && g.question === group.question && active(g, now)));
    }
    const record = grant(data, items[0], request, [...selected], now);
    record.batch_id = data.jobs.find(j => j.items.includes(items[0])).batch_id;
    for (const item of items) item.grant_id = record.id;
    const updated = await refresh(dataRoot, data, selected, now, commit, true);
    return { revision: data.revision, id: record.id, updated };
  });
}

export async function revokeAnswer({ dataRoot, revision, id, confirmed }) {
  return transaction(dataRoot, async (data, commit) => {
    requireInput(confirmed === true);
    const now = Date.now();
    const record = data.grants.find(g => g.id === id);
    current(data.revision === revision && record && !record.revoked_at);
    revoke(record, now);
    const updated = await refresh(dataRoot, data, record.targets, now, commit);
    return { revision: data.revision, updated };
  });
}

const heading = '## H) Draft Application Answers (draft)';
const marker = '<!-- career-fetch:scoped-drafts -->';

function withDrafts(report, items, managed) {
  const drafts = items.filter(i => i.draft).map(i => ({ question: i.canonical, answer: i.draft }));
  const at = JD_HEADING_RE.exec(report)?.index ?? report.length;
  const top = report.slice(0, at);
  const start = top.indexOf(`${heading}\n${marker}\n`);
  if (start < 0 && !drafts.length) return report;
  // A human-edited or translated Block H is never a replaceable scratch area.
  current(start >= 0 ? managed : !parseDraftAnswersBlockH(report));
  const pos = start < 0 ? at : start;
  const body = drafts.map(d => `**${d.question}**\n\n${d.answer}\n\n`).join('');
  const next = `${report.slice(0, pos)}${start < 0 ? '\n' : ''}${body ? `${heading}\n${marker}\n\n${body}` : ''}${report.slice(at)}`;
  current(hash(parseDraftAnswersBlockH(next)?.freeText ?? []) === hash(drafts));
  return next;
}

// The ledger rename prepares an exact replacement. A crash on either side
// of the report rename can only finish that edit, against that same T01 CAS.
async function commitCollection(dataRoot, data, job, state, commit, recovering = false) {
  const { name, before, managed, revision } = job.prepared;
  const dir = join(dataRoot, 'reports');
  current(typeof name === 'string' && basename(name) === name && !/[\\:]/.test(name)
    && parseReportFilename(name)?.reportNum === state.report_num && lstatSync(dir).isDirectory());
  const path = safeFile(dir, name);
  const lock = await acquireDirLock(`${path}.lock`, locks);
  try {
    const report = readFileSync(safeFile(dir, name), 'utf8');
    const sha = digest(report);
    current(sha === before || (recovering && sha === job.report_sha));
    const next = sha === before ? withDrafts(report, job.items, managed) : report;
    current(digest(next) === job.report_sha);
    const inspected = structuredClone(state);
    inspected.verified.evaluate.sha256 = sha;
    const plan = inspectArtifacts({ dataRoot, state: inspected, inputs: state.inputs });
    current(plan.step === 'form' && plan.status === 'queued' && job.pdf === state.verified.cv.pdf_sha256
      && sourcesCurrent(dataRoot, job));
    const result = projection(job, data, Date.now());
    if (recovering) current(job.questions === result.questions);
    return await syncFormQuestions({ dataRoot, job_id: job.job_id, revision, ...result }, expected => {
      current(expected === before && readFileSync(safeFile(dir, name), 'utf8') === report);
      // A grant can expire after the ledger rename but before the state
      // rename. Fence the current projection before publishing needs_input.
      if (!recovering || !job.answer_versions.includes(result.answers)) {
        job.questions = result.questions;
        job.answer_versions = [result.answers];
        commit();
      }
      if (next !== report) writeFileAtomic(path, next, { mode: 0o600 });
      return job.report_sha;
    });
  } finally {
    releaseOrWarn(lock);
  }
}

// T05 verifies each complete assertion; no uncited prose can hitch a ride
// on a valid claim. Only the trusted worker can check this particular CV
// and the candidate's motivation for this particular job.
async function checkedDraft(item, draft, state, verifyDraft, dataRoot) {
  if (!draft || !fits(item, draft.answer)
      || !Array.isArray(draft.claims) || !draft.claims.length || draft.answer.trim() !== draft.answer
      || /^(?:#{1,6}\s|\*\*|```|---)|\r|<!--/m.test(draft.answer)) return null;
  const evidence = await checkEvidence({ dataRoot, consumer: 'answer', claims: draft.claims })
    .catch(() => ({ ok: false }));
  if (!evidence.ok || evidence.allowed.map(c => c.text).join(' ') !== draft.answer
      || typeof verifyDraft !== 'function') return null;
  const sources = evidence.allowed.map(({ source, version }) => ({ source, version }));
  if (draft.claims.some(c => c.source === STORY_BANK_SOURCE) && !sources.some(c => c.source === STORY_BANK_SOURCE)) {
    sources.push({ source: STORY_BANK_SOURCE, version: sourceDigest(dataRoot, STORY_BANK_SOURCE) });
  }
  const proof = await verifyDraft({ dataRoot, state: structuredClone(state), question: item.canonical,
    draft: structuredClone(draft), claims: evidence.allowed });
  if (!proof || proof.verified !== true || proof.answer !== draft.answer
      || proof.pdf_sha256 !== state.verified.cv.pdf_sha256 || proof.job_id !== state.job_id
      || (!mayShareQuestion(item.canonical) && proof.candidate_motivation !== true)) return null;
  item.sources = sources;
  return draft.answer;
}

/**
 * Trusted application worker only. No model is launched here. `match` is
 * T07's optional profile + condition check; absent it, even a future grant
 * remains only a suggestion. Draft text never becomes a reusable grant.
 */
export async function collectQuestions({ dataRoot, job_id, revision, batch_id, questions,
  authorized, budgetAvailable, verifyDraft, match, native }) {
  const state = readJob({ dataRoot, job_id });
  current(state && state.revision === revision && state.step === 'form'
    && ['queued', 'needs_input', 'ready'].includes(state.status) && state.verified.review?.approved
    && state.verified.evaluate.score >= 4.5 && authorized === true && budgetAvailable === true);
  requireInput(typeof batch_id === 'string' && batch_id.trim() && batch_id.length <= 128
    && Array.isArray(questions) && questions.length <= MAX_QUESTIONS);
  const inspection = inspectArtifacts({ dataRoot, state, inputs: state.inputs });
  current(inspection.step === 'form' && inspection.status === 'queued');
  const dir = join(dataRoot, 'reports');
  const name = state.expected.report?.slice(8)
    ?? readdirSync(dir).find(file => parseReportFilename(file)?.reportNum === state.report_num);
  current(name && lstatSync(dir).isDirectory());
  const path = safeFile(dir, name);
  const report = readFileSync(path, 'utf8');
  current(digest(report) === state.verified.evaluate.sha256);
  const title = report.match(/^#[ \t]+Evaluation:[ \t]+(.+?)[ \t]+(?:—|--|–|-)[ \t]+(.+)$/m);
  const job = { job_id, batch_id, created_at: state.created_at, report_num: state.report_num,
    company: title[1].trim(), role: title[2].trim(),
    fingerprint: state.fingerprint, review: state.verified.review.version, pdf: state.verified.cv.pdf_sha256, items: [] };
  for (const raw of questions) {
    requireInput(raw && typeof raw === 'object');
    const item = { ...field(raw), id: randomUUID() };
    item.reason = mayShareQuestion(item.canonical) ? 'answer_required' : 'personal_context_required';
    const proposal = native ? proposeMotivation({ dataRoot, state, item, company: job.company, role: job.role,
      readInputs: native.readInputs, isAuthorized: native.isAuthorized }) : { draft: raw.draft, verifyDraft };
    item.draft = await checkedDraft(item, proposal?.draft, state, proposal?.verifyDraft, dataRoot);
    if (proposal?.draft && !item.draft) item.reason = 'evidence_required';
    if (native && item.draft) item.report_only = true;
    job.items.push(item);
  }
  return transaction(dataRoot, async (data, commit) => {
    const previous = data.jobs.find(j => j.job_id === job_id);
    const before = state.verified.evaluate.sha256;
    const managed = previous?.report_sha === before && previous.items.some(i => i.draft);
    const preserve = !managed && parseDraftAnswersBlockH(report);
    const now = Date.now();
    for (const [index, item] of job.items.entries()) {
      const old = previous?.items[index];
      if (previous && bound(previous, state) && previous.batch_id === batch_id && old
          && old.canonical === item.canonical && sameConstraints(item, old)
          && grantFor(data, old, now)) {
        item.id = old.id;
        item.grant_id = old.grant_id;
        item.draft = null;
        delete item.report_only;
      } else if (item.report_only && preserve) {
        item.draft = null;
        delete item.report_only;
      } else if (!previous && item.complete && !item.draft && mayShareQuestion(item.canonical) && typeof match === 'function') {
        const matches = [];
        for (const g of data.grants) {
          if (g.scope !== 'future' || g.batch_id === batch_id || !active(g, now)
              || !sameConstraints(item, g) || !fits(item, g.answer)) continue;
          const result = await match(structuredClone(item), structuredClone(g));
          if (result === 'conflict') item.reason = 'profile_conflict';
          if (result === true) matches.push(g);
        }
        if (matches.length === 1 && item.reason !== 'profile_conflict') {
          const [future] = matches;
          future.targets.push(item.id);
          item.grant_id = future.id;
        }
      }
    }
    job.prepared = { revision, name, before, managed };
    job.report_sha = digest(withDrafts(report, job.items, managed));
    data.jobs = data.jobs.filter(j => j.job_id !== job_id);
    data.jobs.push(job);
    return commitCollection(dataRoot, data, job, state, commit);
  });
}
