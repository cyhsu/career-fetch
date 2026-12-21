/**
 * T01: inspect local evidence, never run a model, merge, render or submit.
 * Inputs are complete per-job snapshots, not patches. Split contact-only
 * fields out of resume/profile; hash only this form's questions and answers.
 * If a change cannot be isolated, hash the whole source (invalidate earlier).
 */
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { hasEmbeddedJdArchive, parseReportFilename } from '../../check-jd-archive.mjs';
import { rawTrackerPath } from '../../path-resolver.mjs';
import { normalizeUrl, stripTrackingParams } from '../../url-key.mjs';
import { linkedInCanonicalKey } from '../linkedin-url.mjs';
import {
  detectColumns, extractTrackerReportNumbers, parseTrackerRow, resolveTsvColumns,
  soleMarkdownLink, unwrapReportUrlToken,
} from '../../tracker-parse.mjs';
import { JD_ARCHIVE_HEADING, JD_HEADING_RE, NEXT_REPORT_SECTION_RE } from '../jd-archive-section.mjs';
import { machineSummarySection } from '../machine-summary-section.mjs';
import { loadYaml } from '../yaml-document.mjs';
import { formatScore } from '../../web/src/lib/report-persist.mjs';

export const STEPS = Object.freeze(['evaluate', 'track', 'cv', 'review', 'form']);
const sources = {
  resume: 'evaluate', profile: 'evaluate', experience: 'evaluate', evidence: 'evaluate',
  jd: 'evaluate', contact: 'cv', template: 'cv', questions: 'form', answers: 'form',
};

export function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function isDigest(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function complete(snapshot) {
  return snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)
    && Object.keys(snapshot).length === Object.keys(sources).length
    && Object.keys(sources).every(key => Object.hasOwn(snapshot, key));
}

export function validInputs(inputs) {
  return Boolean(complete(inputs) && Object.values(inputs).every(isDigest));
}

/**
 * Hash UTF-8 strings or buffers for resume, profile, experience, evidence,
 * jd, contact, template, questions and answers. Use an empty string for a
 * known absent optional source, never for a failed read.
 */
export function inputDigests(raw) {
  if (!complete(raw) || Object.values(raw).some(v => typeof v !== 'string' && !Buffer.isBuffer(v))) {
    throw new TypeError('Expected a complete automation input snapshot');
  }
  return Object.fromEntries(Object.keys(sources).map(key => [
    key, digest(key === 'jd' ? raw.jd.toString().trim() : raw[key]),
  ]));
}

/** Keep the employer URL for archival; only compare its tracking-free key.
 * An ATS id alone could match the same id on a different employer host. */
export function employerUrlKey(url) {
  return linkedInCanonicalKey(url) || normalizeUrl(stripTrackingParams(url));
}

export function postingFingerprint(url, jd) {
  const parsed = new URL(url);
  if (!isDigest(jd) || typeof url !== 'string' || !/^https?:\/\/[^\s\\]+$/i.test(url)
      || parsed.username || parsed.password) {
    throw new TypeError('Invalid posting identity');
  }
  return digest(JSON.stringify([employerUrlKey(parsed.href), jd]));
}

export function staleSteps(previous, current) {
  if (!validInputs(previous) || !validInputs(current)) return [...STEPS];
  const changed = Object.keys(sources).filter(key => previous[key] !== current[key]);
  return changed.length ? STEPS.slice(Math.min(...changed.map(key => STEPS.indexOf(sources[key])))) : [];
}

export function inputVersion(step, inputs) {
  if (!validInputs(inputs) || !STEPS.includes(step)) throw new TypeError('Invalid input version');
  const keys = Object.keys(sources).filter(key => STEPS.indexOf(sources[key]) <= STEPS.indexOf(step));
  return digest(JSON.stringify([step, ...keys.map(key => inputs[key])]));
}

export function validExpected(expected, num) {
  if (!expected || Object.keys(expected).length !== 3 + Number(Object.hasOwn(expected, 'prior_cv'))
      || (Object.hasOwn(expected, 'prior_cv') && (!expected.pdf || !isDigest(expected.prior_cv)))) return false;
  const { report, capture, pdf } = expected;
  const pathMatches = (path, re) => typeof path === 'string' && re.test(path)
    && !/[\\:\x00-\x1f]/.test(path) && !path.includes('..');
  return (report === null || (pathMatches(report, /^reports\/[^/]+\.md$/)
      && parseReportFilename(report.slice(8))?.reportNum === num))
    && (capture === null || (pathMatches(capture, /^jds\/\d+-[^/]+\.(?:txt|md)$/)
      && Number(capture.slice(4).split('-')[0]) === num))
    && (pdf === null || pathMatches(pdf, /^output\/[^/]+\.pdf$/));
}

// No file from an untrusted report, tracker cell or index is opened. Only
// expected names or files found by the reserved report prefix are inspected.
function localPath(root, name) {
  let path = root;
  for (const part of name.split('/')) {
    if (!part || part === '.' || part === '..' || part.includes('\\')) throw new Error('Invalid path');
    path = join(path, part);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return null;
    if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) throw new Error('Unsafe file');
  }
  return path;
}

function read(root, name, encoding = 'utf8') {
  const file = localPath(root, name);
  return file ? readFileSync(file, encoding) : null;
}

function scoreOf(markdown) {
  const header = markdown.split(/^##\s/m, 1)[0];
  const lines = [...header.matchAll(/^\*\*Score:\*\*[ \t]*(.*)$/gim)];
  if (lines.length !== 1 || !/^\d+(?:\.\d+)?\s*\/\s*5$/.test(lines[0][1].trim())) return null;
  const score = Number(lines[0][1].split('/')[0]);
  if (!Number.isFinite(score) || score > 5) return null;
  const summary = machineSummarySection(markdown);
  if (summary) {
    const block = summary.match(/^##[ \t]*Machine Summary\s+```(?:yaml|yml)?\s*\n([\s\S]*?)\n```/i);
    const raw = block && loadYaml(block[1])?.score;
    if (!['number', 'string'].includes(typeof raw) || !/^\d+(?:\.\d+)?(?:\/5)?$/.test(String(raw))
        || Number(String(raw).split('/')[0]) !== score) return null;
  }
  return score;
}

function verifiedArchive(root, markdown, { expected, inputs }) {
  const heading = JD_HEADING_RE.exec(markdown);
  if (heading && hasEmbeddedJdArchive(markdown)) {
    const text = markdown.slice(heading.index + heading[0].length).split(NEXT_REPORT_SECTION_RE, 1)[0].trim();
    return digest(text) === inputs.jd ? text : null;
  }
  if (!expected.capture) return null;
  const capture = read(root, expected.capture)?.trim();
  return capture && digest(capture) === inputs.jd && hasEmbeddedJdArchive(`${JD_ARCHIVE_HEADING}\n${capture}`)
    ? capture : null;
}

// The only report edit permitted during generate_cv. Keep the exact replaced
// line so recovery can reconstruct and hash the entire original evaluation.
export function reportWithPdf(markdown, pdf, replacing = false) {
  const header = markdown.split(/^##\s/m, 1)[0];
  const fields = [...header.matchAll(/^\*\*PDF:\*\*.*$/gim)];
  if (replacing) {
    if (fields.length !== 1 || fields[0][0] !== `**PDF:** ${pdf}`) throw new Error('Changed PDF header');
    return { original: fields[0][0], markdown };
  }
  if (fields.length !== 1 || !/^\*\*PDF:\*\*[ \t]*(?:pending|not generated|❌|-)[ \t]*$/i.test(fields[0][0])) {
    throw new Error('Missing or ambiguous PDF header');
  }
  const [original] = fields[0];
  const offset = fields[0].index;
  return { original, markdown: markdown.slice(0, offset) + `**PDF:** ${pdf}` + markdown.slice(offset + original.length) };
}

function inspectReport(root, state, observations) {
  const dir = localPath(root, 'reports');
  const matches = dir ? readdirSync(dir).filter(file =>
    parseReportFilename(file)?.reportNum === state.report_num) : [];
  if (!matches.length) return null;
  const report = `reports/${matches[0]}`;
  if (matches.length !== 1 || (state.expected.report && state.expected.report !== report)) {
    throw new Error('Conflicting report');
  }
  const bytes = read(root, report, null);
  const text = bytes.toString('utf8');
  if (!Buffer.from(text).equals(bytes)) throw new Error('Invalid report encoding');
  const header = text.split(/^##\s/m, 1)[0];
  const urls = [...header.matchAll(/^\*\*URL:\*\*[ \t]*(.*)$/gim)];
  const url = urls.length === 1 && unwrapReportUrlToken(urls[0][1].trim());
  const title = header.match(/^#[ \t]+Evaluation:[ \t]+(.+?)[ \t]+(?:—|--|–|-)[ \t]+(.+)$/m);
  const score = scoreOf(text);
  const jd = verifiedArchive(root, text, state);
  if (!title || !url || postingFingerprint(url, state.inputs.jd) !== state.fingerprint || score === null
      || !jd) throw new Error('Unverified report');
  const sha256 = digest(bytes);
  const old = state.verified.evaluate?.sha256;
  if (old && old !== sha256) {
    const original = observations.cv?.original_pdf_line;
    if (state.status !== 'running' || state.next !== 'generate_cv' || state.model_pending !== 'cv'
        || !state.expected.pdf || typeof original !== 'string') return { changed: true };
    const prior = text.replace(`**PDF:** ${state.expected.pdf}`, () => original);
    if (digest(prior) !== old || reportWithPdf(prior, state.expected.pdf).markdown !== text) return { changed: true };
  }
  return { report, url, company: title[1].trim(), role: title[2].trim(), score, sha256, jd };
}

/** Server-only re-admission input. Never put the archive in an overview or a job snapshot. */
export function verifiedPosting({ dataRoot, state }) {
  const report = inspectReport(dataRoot, state, {});
  if (!report || report.changed || report.sha256 !== state.verified.evaluate?.sha256) return null;
  const { url, company, role: title, jd } = report;
  return { url, company, title, jd };
}

function linksReport(cell, report, num) {
  const link = soleMarkdownLink(cell);
  return link && /^\d+$/.test(link.label) && Number(link.label) === num
    && [report, `../${report}`].includes(link.target);
}

function inspectTracker(root, state, { report, url, company, role, score }) {
  const tracker = rawTrackerPath(root);
  const name = relative(root, tracker).replaceAll('\\', '/');
  if (isAbsolute(name) || name.startsWith('../')) throw new Error('Tracker outside job root');
  const text = read(root, name);
  const lines = text?.split(/\r?\n/) ?? [];
  const columns = detectColumns(lines);
  if (text !== null && !columns) throw new Error('Unrecognized tracker');
  const rows = lines.map(line => parseTrackerRow(line, columns)).filter(Boolean);
  const num = state.report_num;
  const key = employerUrlKey(url);
  const matches = rows.filter(row => extractTrackerReportNumbers(row.report, row.notes).includes(num)
    || employerUrlKey(row.url) === key);
  if (matches.length) {
    const [row] = matches;
    if (matches.length !== 1 || (row.url && employerUrlKey(row.url) !== key)
        || row.company !== company || row.role !== role || !row.status
        || !Number.isSafeInteger(row.num) || row.num <= 0) {
      throw new Error('Conflicting tracker row');
    }
    if (linksReport(row.report, report, num)) return { tracker_num: row.num };
    const previous = extractTrackerReportNumbers(row.report, row.notes);
    if (!row.url || previous.length !== 1 || previous[0] === num) {
      throw new Error('Conflicting tracker report');
    }
  }

  const stem = report.slice('reports/'.length).replace(/-\d{4}-\d{2}-\d{2}\.md$/, '');
  const addition = `batch/tracker-additions/${stem}.tsv`;
  const pending = read(root, addition);
  if (pending === null) return { next: 'rebuild_addition' };
  const [labels, line, ...rest] = pending.trimEnd().split(/\r?\n/);
  const header = labels.split('\t');
  const cells = line?.split('\t');
  const { map, missing, duplicates, unknown } = resolveTsvColumns(header);
  if (rest.length || missing.length || duplicates.length || unknown.length || cells?.length !== header.length
      || !/^\d+$/.test(cells[map.num]) || Number(cells[map.num]) !== num
      || !linksReport(cells[map.report], report, num) || cells[map.url] !== url
      || cells[map.company] !== company || cells[map.role] !== role || cells[map.status] !== 'Evaluated'
      || !/^\d+(?:\.\d+)?\/5$/.test(cells[map.score])
      || (Number(cells[map.score].split('/')[0]) !== score && cells[map.score] !== formatScore(String(score)))) {
    throw new Error('Conflicting tracker addition');
  }
  return { next: 'merge_tracker' };
}

function indexed(root, num, pdf) {
  const index = read(root, 'data/pdf-index.tsv') ?? '';
  const entries = index.split(/\r?\n/).map(line => line.split('\t')).filter(([id, , , , , kind]) =>
    /^\d+$/.test(id) && Number(id) === num && (!kind || kind === 'cv'));
  if (!entries.length) return false;
  if (entries.length !== 1 || entries[0][1] !== pdf) throw new Error('Conflicting PDF index');
  return true;
}

// Bind only the worker's row, never the whole shared index. A matching PDF
// alone cannot authorize replacing an edited HTML file or citation draft.
export function cvBundleDigest(root, { job_id, report_num, expected }, bytes) {
  if (!/^[a-z0-9][a-z0-9_-]{0,95}$/.test(job_id)) throw new Error('Invalid CV identity');
  const { pdf } = expected;
  const html = pdf.replace(/\.pdf$/, '.html');
  const rows = read(root, 'data/pdf-index.tsv').split(/\r?\n/).filter(line => {
    if (!line.trim() || line.startsWith('#')) return false;
    const [id, file, source, , , kind] = line.split('\t');
    return file === pdf || source === html || (Number(id) === report_num && kind?.trim() !== 'cover');
  });
  const [id, file, source, , , kind] = rows[0]?.split('\t') ?? [];
  if (rows.length !== 1 || Number(id) !== report_num || file !== pdf || source !== html || kind !== 'cv') {
    throw new Error('Conflicting automation CV row');
  }
  return digest(JSON.stringify([rows[0], digest(bytes ?? read(root, pdf, null)),
    digest(read(root, html, null)), digest(read(root, `data/automation/.cv-${job_id}.json`, null))]));
}

/**
 * Trusted *observations* from the renderer, independent reviewer and live
 * form reader, never raw model output. Bind each result to its exact inputs,
 * report and PDF bytes. Only a normalized proof is retained. A live form
 * observation must be supplied again on restart, even for a ready job.
 */
function proofFor(step, state, pdf) {
  const { inputs, report_num, fingerprint } = state;
  const proof = { report_num, pdf_sha256: pdf, version: inputVersion(step, inputs) };
  if (step === 'cv') return { ...proof, render_passed: true };
  if (step === 'review') {
    return { ...proof, jd: inputs.jd, evidence: inputs.evidence, approved: true };
  }
  return { ...proof, fingerprint, questions: inputs.questions, answers: inputs.answers,
    attachment: pdf, session_valid: true, checked: true };
}

function matches(actual, expected) {
  return actual && Object.entries(expected).every(([key, value]) => actual[key] === value);
}

export function validVerified(state) {
  const { verified, inputs } = state;
  if (!verified || typeof verified !== 'object' || Array.isArray(verified)) return false;
  const n = Object.keys(verified).length;
  if (n > STEPS.length || !STEPS.slice(0, n).every(step => Object.hasOwn(verified, step))) return false;
  if (n && (!isDigest(verified.evaluate?.sha256) || !Number.isFinite(verified.evaluate.score)
      || verified.evaluate.score < 0 || verified.evaluate.score > 5
      || verified.evaluate.version !== inputVersion('evaluate', inputs)
      || Object.keys(verified.evaluate).length !== 3)) return false;
  if (n >= 2 && (!Number.isSafeInteger(verified.track?.tracker_num) || verified.track.tracker_num <= 0
      || Object.keys(verified.track).length !== 1)) return false;
  if (n >= 3 && (!state.expected.pdf || !isDigest(verified.cv?.pdf_sha256)
      || typeof verified.cv.indexed !== 'boolean' || (n > 4 && !verified.cv.indexed))) return false;
  return STEPS.slice(2, n).every(step => {
    const proof = proofFor(step, state, verified.cv.pdf_sha256);
    if (step === 'cv' && Object.hasOwn(verified.cv, 'bundle_sha256')) {
      if (!isDigest(verified.cv.bundle_sha256)) return false;
      proof.bundle_sha256 = verified.cv.bundle_sha256;
    }
    return matches(verified[step], proof)
      && Object.keys(verified[step]).length === Object.keys(proof).length + Number(step === 'cv');
  });
}

/**
 * Read-only plan for a snapshot from readJob(). A trusted observation has
 * {report_num, pdf_sha256, version: inputVersion(step, inputs)}, plus:
 *   cv:     render_passed
 *   review: approved, jd and evidence (input digests)
 *   form:   checked, session_valid, fingerprint, questions and answers
 *           (input digests), attachment (digest of the observed upload).
 * Do not synthesize success from expected values. Absent checks stay pending.
 */
export function inspectArtifacts({ dataRoot, state, inputs, observations = {} }) {
  const verified = {};
  let step = 'evaluate';
  const stop = error => {
    // Keep the original evaluation binding through failed inspections. An
    // explicit invalidation with a fresh reservation is what replaces it.
    if (step === 'evaluate' && state?.verified?.evaluate) verified.evaluate = state.verified.evaluate;
    return { status: 'needs_check', step, next: null, verified, error };
  };
  const pending = next => {
    // Repeated restarts must not turn missing or damaged evidence into a
    // fresh paid request just because the first inspection withdrew a proof.
    if (state.step === step && state.status === 'needs_check' && ['evaluate', 'cv', 'review'].includes(step)
        && state.error !== 'inputs_changed') return stop(state.error);
    if (state.model_pending === step) return stop('outcome_unknown');
    return { status: 'queued', step, next, verified, error: null };
  };
  if (typeof dataRoot !== 'string' || !isAbsolute(dataRoot) || state?.schema_version !== 1
      || !isDigest(state.fingerprint) || !Number.isSafeInteger(state.report_num) || state.report_num < 1
      || !validExpected(state.expected, state.report_num) || !validInputs(state.inputs)
      || !validVerified(state)) return stop('invalid_job');
  const stale = staleSteps(state.inputs, inputs);
  if (stale.length) {
    for (const key of STEPS) {
      step = key;
      if (stale.includes(key) || !state.verified[key]) break;
      verified[key] = state.verified[key];
      if (key === 'cv' && !verified.cv.indexed) {
        if (!stale.includes('review') && state.verified.review) verified.review = state.verified.review;
        break;
      }
    }
    return stop('inputs_changed');
  }
  const root = resolve(dataRoot);
  try {
    const report = inspectReport(root, state, observations);
    if (!report) return state.verified.evaluate ? stop('report_missing') : pending('evaluate');
    if (report.changed) return stop('report_changed');
    const { sha256, score } = report;
    if (state.verified.evaluate && state.verified.evaluate.sha256 !== sha256) {
      const bytes = read(root, state.expected.pdf, null);
      if (!bytes?.subarray(0, 5).equals(Buffer.from('%PDF-'))
          || !matches(observations.cv, proofFor('cv', state, digest(bytes)))
          || !indexed(root, state.report_num, state.expected.pdf)) return stop('report_changed');
    }
    verified.evaluate = { sha256, score, version: inputVersion(step, inputs) };

    step = 'track';
    const row = inspectTracker(root, state, report);
    if (row.next) return pending(row.next);
    verified.track = row;

    step = 'cv';
    const pdf = state.expected.pdf && read(root, state.expected.pdf, null);
    if (state.expected.prior_cv && !observations.cv) {
      if (!pdf || cvBundleDigest(root, state, pdf) !== state.expected.prior_cv) return stop('render_unverified');
      return pending('generate_cv');
    }
    if (!pdf) return state.verified.cv ? stop('pdf_missing') : pending('generate_cv');
    const pdfHash = digest(pdf);
    const cv = proofFor(step, state, pdfHash);
    const rendered = Object.hasOwn(observations, step) ? observations.cv : state.verified.cv;
    if (!pdf.subarray(0, 5).equals(Buffer.from('%PDF-')) || !matches(rendered, cv)) {
      return stop('render_unverified');
    }
    const inIndex = indexed(root, state.report_num, state.expected.pdf);
    if (rendered.bundle_sha256 || state.expected.prior_cv) {
      if (!isDigest(rendered.bundle_sha256) || (inIndex && cvBundleDigest(root, state, pdf) !== rendered.bundle_sha256)) {
        return stop('render_unverified');
      }
      cv.bundle_sha256 = rendered.bundle_sha256;
    }
    verified.cv = { ...cv, indexed: inIndex };
    if (!verified.cv.indexed) {
      if (matches(state.verified.review, proofFor('review', state, pdfHash))) {
        verified.review = state.verified.review;
      }
      return { status: 'queued', step, next: 'repair_index', verified, error: null };
    }

    step = 'review';
    const review = Object.hasOwn(observations, step) ? observations.review : state.verified.review;
    if (review === undefined) return pending('review_cv');
    const approval = proofFor(step, state, pdfHash);
    if (!matches(review, approval)) return stop('review_unverified');
    verified.review = approval;

    step = 'form';
    if (observations.form?.session_valid !== true) return pending('read_form');
    const form = proofFor(step, state, pdfHash);
    if (!matches(observations.form, form)) return stop('form_unverified');
    verified.form = form;
    return { status: 'ready', step, next: null, verified, error: null };
  } catch {
    return stop('artifact_unverified');
  }
}
