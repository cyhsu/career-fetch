import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  accessSync, closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, realpathSync, statSync,
} from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { getCodeRoot, getDataRoot, isPluginInstallCopy, UnsafeDataRootError } from '../../path-resolver.mjs';
import { writeFileAtomic } from '../../tracker-utils.mjs';
import { isAggregatorUrl } from '../../url-key.mjs';
import { coreProfileEnv } from '../../web/src/lib/core/profile-path.mjs';
import { prepareCliLaunch } from '../../web/src/lib/cli-launch.mjs';
import { isTruncatedJd } from '../../web/src/lib/jd-prefetch.mjs';
import { validateJdText } from '../../web/src/lib/jd-source.mjs';
import { acquireDirLock, releaseOrWarn } from '../dir-lock.mjs';
import { linkedInCanonicalKey } from '../linkedin-url.mjs';

const nonempty = value => typeof value === 'string' && value.trim() !== '';
const probeOptions = {
  cwd: getCodeRoot(), encoding: 'utf8', timeout: 20_000,
  stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
};

function checkedRoot(dataRoot) {
  if (!nonempty(dataRoot) || !isAbsolute(dataRoot)) throw new Error('Expected an absolute doctor data_root.');
  if (isPluginInstallCopy(dataRoot)) throw new UnsafeDataRootError(dataRoot, 'data_root');
  if (!statSync(dataRoot).isDirectory()) throw new Error('Scheduled data_root is not a directory.');
  accessSync(dataRoot, constants.R_OK | constants.W_OK | constants.X_OK);
  return dataRoot;
}

/** Read-only. Run on every scheduler invocation, before even a heartbeat or a lock. */
export function scheduledPreflight({ spawnDoctor = spawnSync } = {}) {
  let env = process.env;
  // The web anchors relative profile overrides at the data root. Even an unsafe
  // override must go through doctor so the user gets its exact refusal.
  if (env.CAREER_OPS_PROFILE?.trim() && !isAbsolute(env.CAREER_OPS_PROFILE.trim())) {
    try { env = coreProfileEnv(getDataRoot()); } catch (error) {
      if (!(error instanceof UnsafeDataRootError)) throw error;
    }
  }
  let result, report;
  try {
    result = spawnDoctor(process.execPath, ['doctor.mjs', '--json'], { ...probeOptions, env });
    report = JSON.parse(result.stdout);
  } catch {
    throw new Error('Scheduled jobs stopped: node doctor.mjs --json failed or returned invalid JSON.');
  }
  if (report?.dataRootError) {
    throw new Error(report.warnings?.[0] || 'Doctor refused the data root.');
  }
  if (result.status !== 0 || result.error || result.signal || typeof report?.onboardingNeeded !== 'boolean'
      || !Array.isArray(report.missing) || !report.missing.every(nonempty)
      || !Array.isArray(report.unpersonalized)
      || !report.unpersonalized.every(entry => nonempty(entry?.path) && nonempty(entry.impact))) {
    throw new Error('Scheduled jobs stopped: node doctor.mjs --json failed or returned an incomplete report.');
  }
  const notes = report.unpersonalized.map(entry => `${entry.path}: ${entry.impact}`);
  if (report.unpersonalized.some(entry => entry.path === 'modes/_profile.md')) {
    notes.push('Every score changes with modes/_profile.md.');
  }
  if (notes.length) notes.push('Ask career-fetch to personalize these files from resume.md. Paid scheduling is blocked; rehearse with synthetic data only.');
  if (report.onboardingNeeded || report.missing.length) {
    const missing = report.missing.length ? ` Missing: ${report.missing.join(', ')}.` : '';
    throw new Error([`Scheduled jobs stopped: complete onboarding first.${missing}`, ...notes].join('\n'));
  }
  return { dataRoot: checkedRoot(report.data_root), warning: notes.join('\n') };
}

export function findClaude() {
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    for (const name of process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude']) {
      const file = join(dir, name);
      try {
        accessSync(file, constants.X_OK);
        if (statSync(file).isFile()) return file;
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) throw error;
      }
    }
  }
  return null;
}

/** Only Claude supports the scheduled workers. Never print the account JSON or send a prompt. */
export function paidPreflight({ spawnCli = spawnSync, binPath = spawnCli === spawnSync ? findClaude() : 'claude' } = {}) {
  let result;
  if (binPath) {
    const launch = prepareCliLaunch(binPath, ['auth', 'status', '--json']);
    result = spawnCli(launch.command, launch.args, probeOptions);
  }
  if (!result || result.error || result.signal) {
    throw new Error('Paid processing stopped: Claude CLI unavailable. Check the scheduler PATH.');
  }
  let auth;
  try { auth = JSON.parse(result.stdout); } catch { /* unverifiable */ }
  if (result.status !== 0 || auth?.loggedIn !== true) {
    throw new Error('Paid processing stopped: Claude sign-in not verified. Run claude auth login and check the scheduler account.');
  }
  return binPath;
}

function syncDirectory(path) {
  if (process.platform === 'win32') return;
  const fd = openSync(path, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function postingDirectory(dataRoot) {
  let dir = realpathSync(checkedRoot(dataRoot));
  for (const component of ['data', 'automation', 'linkedin']) {
    const parent = dir;
    dir = join(dir, component);
    try {
      mkdirSync(dir, { mode: 0o700 });
      syncDirectory(parent);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    if (!lstatSync(dir).isDirectory()) throw new Error('Unsafe LinkedIn capture directory.');
  }
  return dir;
}

function employerLink(value) {
  if (!nonempty(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !isAggregatorUrl(value);
  } catch { return false; }
}

const usableJd = text => validateJdText(text).ok && !isTruncatedJd(text);

/**
 * Trusted adapters only. `attempt` performs ONE public browser/CLI extraction,
 * returning {complete: true, text} only for a real JD body, or {closedEvidence}.
 * `confirmEmployer` compares the actual role and checks employer liveness, not
 * just a board title match. A pasted JD and an employer URL are inputs, not proof.
 * Keep the same roundId across modes and interrupted runs. Never automatically
 * requeue a pending result. Only `ready` may enter evaluation (via posting-guard).
 */
export async function guardLinkedInPosting({
  dataRoot, roundId, url, company, title, jd, closedEvidence, employerUrl, attempt, confirmEmployer,
}) {
  const key = linkedInCanonicalKey(url);
  if (!key || !nonempty(roundId) || new URL(url).username || new URL(url).password) {
    throw new Error('Expected a LinkedIn posting and a stable roundId.');
  }
  const dir = postingDirectory(dataRoot);
  const id = createHash('sha256').update(JSON.stringify([roundId, key])).digest('hex');
  const path = join(dir, `${id}.json`);
  const lock = await acquireDirLock(`${path}.lock`, { timeoutMs: 30_000, retryMs: 40, staleMs: 60_000 });
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('Unsafe LinkedIn capture file.');
    const record = stat ? JSON.parse(readFileSync(path, 'utf8'))
      : { version: 1, id, originalUrl: url, status: 'pending', jd: null };
    if (record?.version !== 1 || record.id !== id || linkedInCanonicalKey(record.originalUrl) !== key
        || !['pending', 'closed'].includes(record.status) || (record.jd !== null && !usableJd(record.jd))) {
      throw new Error('Invalid LinkedIn capture; refusing to retry.');
    }
    const save = () => {
      writeFileAtomic(path, JSON.stringify(record), { mode: 0o600 });
      syncDirectory(dir);
    };
    const base = { originalUrl: record.originalUrl, requeue: false };
    const closed = () => {
      record.status = 'closed';
      save();
      return { ...base, status: 'closed' };
    };
    if (record.status === 'closed') return { ...base, status: 'closed' };
    if (nonempty(closedEvidence)) return closed();
    const pasted = usableJd(jd);
    if (pasted) record.jd = jd;
    // The file itself consumes the attempt. A crash before the adapter returns
    // leaves the same pending result as a failed CLI extractor, never a retry.
    if (!stat || pasted) save();
    if (!stat && !record.jd && !employerUrl && attempt) {
      let page;
      try { page = await attempt(url); } catch { /* pending, not closed */ }
      if (nonempty(page?.closedEvidence)) return closed();
      if (page?.complete === true && usableJd(page.text)) {
        record.jd = page.text;
        save();
      }
    }
    const pending = { ...base, status: 'pending', reason: 'JD unavailable; paste text or provide employer URL' };
    const origin = employerLink(employerUrl) ? employerUrl : undefined;
    if (!record.jd && !origin) return pending;
    let verification;
    try {
      verification = await confirmEmployer?.({ url: record.originalUrl, company, title, origin, jd: record.jd });
    } catch { /* unconfirmed */ }
    if (verification?.verdict === 'board_without_role' && verification.complete === true) {
      return { ...base, status: 'stale' };
    }
    if (verification?.sameRole !== true || !employerLink(verification.employerUrl)
        || !['found', 'employer_url'].includes(verification.verdict) || !['open', 'closed'].includes(verification.live)) {
      return { ...pending, reason: verification?.verdict === 'unidentified' ? 'Employer unidentified' : 'Employer unconfirmed' };
    }
    if (verification.live === 'closed') return closed();
    if (!record.jd && usableJd(verification.jd)) {
      record.jd = verification.jd;
      save();
    }
    if (!record.jd) return pending;
    return { ...base, status: 'ready', jd: record.jd, employerUrl: verification.employerUrl };
  } finally {
    releaseOrWarn(lock);
  }
}
