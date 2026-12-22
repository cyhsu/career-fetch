import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Server } from 'node:http';
import { basename, isAbsolute } from 'node:path';
import { projectRoot, resolveInsideProject } from '../../apply-scope.mjs';
import { isClosureEvidence } from '../../liveness-core.mjs';
import { pathIsInsideCanonical } from '../../tracker-utils.mjs';
import { isAggregatorUrl } from '../../url-key.mjs';
import { getProfilePath } from '../../web/src/lib/core/profile-path.mjs';
import { isTruncatedJd } from '../../web/src/lib/jd-prefetch.mjs';
import { handoffQuestion, matchHandoffFields, verifyHandoffReadback } from '../../web/src/lib/apply/handoff-gate.mjs';
import { handoffHostsFrom } from '../../web/src/lib/apply/handoff-hosts.mjs';
import { matchQuestion } from '../../web/src/lib/apply/question-match.mjs';
import { unsupportedInAppAts } from '../../web/src/lib/apply/unsupported-ats.mjs';
import { assertSafeApplyUrl } from '../../web/src/lib/apply/url-guard.mjs';
import { readNativeForm } from './handoff-form.mjs';
import { readHandoffFields } from './legend-select.mjs';
import { answersForJob, collectQuestions, reconcileQuestions, withHandoffAnswers } from './questions.mjs';
import { inspectArtifacts, staleSteps, validInputs } from './recovery.mjs';
import { digest, inputVersion, postingFingerprint, readJob, updateJob } from './state.mjs';

function scope(command) {
  return execFileSync(process.execPath, ['apply-scope.mjs', command], {
    cwd: projectRoot(), encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trimEnd();
}

export function checkHandoffRoot(dataRoot) {
  const roots = scope('root').split(/\r?\n/);
  if (!isAbsolute(dataRoot) || !roots.some(root => root === dataRoot || pathIsInsideCanonical(dataRoot, root))) {
    throw new Error('Handoff refused an out-of-scope data root');
  }
}

function handoffHosts(dataRoot) {
  const path = resolveInsideProject(dataRoot, getProfilePath(dataRoot));
  try { return handoffHostsFrom(readFileSync(path, 'utf8')); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return [];
  }
}

// Only an in-process rehearsal server can name a loopback destination. Supplying
// one also disallows all public destinations, including a different form origin.
async function allowed(url, server, identityOnly = false) {
  const target = new URL(url);
  if (target.username || target.password || isAggregatorUrl(url) ||
      /(^|\.)(linkedin\.com|instahyre\.com|cutshort\.io|internshala\.com|naukri\.com)\.*$/i.test(target.hostname)) {
    return false;
  }
  if (server) {
    const address = server instanceof Server && server.listening && server.address();
    // A synthetic HTTPS posting ID can bind the report. The form itself
    // must still be served by this exact loopback server.
    return address?.address === '127.0.0.1' && (target.origin === `http://127.0.0.1:${address.port}`
      || (identityOnly && target.protocol === 'https:' && target.hostname.endsWith('.invalid')));
  }
  if (target.protocol !== 'https:') return false;
  await assertSafeApplyUrl(url);
  return true;
}

// The scheduler can finish its scan while the user reviews the window. Only
// its exact ready revision can be withdrawn by this window, never a successor.
function reviewWindow(browser, page, key, state) {
  let closing;
  const { promise: closed, resolve, reject } = Promise.withResolvers();
  closed.catch(() => { console.error('Handoff cleanup failed. Check the application state.'); });
  function close() {
    if (closing) return closed;
    closing = true;
    clearTimeout(timeout);
    clearInterval(watch);
    withdraw().finally(() => browser.close()).then(resolve, reject);
    return closed;
  }
  async function withdraw() {
    if (readJob(key)?.revision === state.revision) {
      try {
        await updateJob({ ...key, revision: state.revision, action: 'recover', inputs: state.inputs });
      } catch {
        // A concurrent cancellation, answer change or recovery also withdraws the proof.
        if (readJob(key)?.revision === state.revision) throw new Error('Could not withdraw handoff');
      }
    }
  }
  const timeout = setTimeout(close, 15 * 60_000).unref();
  const watch = setInterval(() => {
    try { if (readJob(key)?.revision !== state.revision) close(); } catch { close(); }
  }, 5000).unref();
  browser.once('disconnected', close);
  page.once('close', close);
  page.once('crash', close);
  page.once('framenavigated', close);
  return { close, closed };
}

/**
 * Trusted worker entry point. Supply the current profile (not form data) and
 * the observed questions including type, hints, options and maxLength. Use
 * [] for no hints and null for no options/limit. Pass the same batch_id on
 * resume. Omit questions to discover them in a fresh, read-only native form.
 * Unresolved questions never reach the fill step.
 */
export async function prepareApplication({
  dataRoot, job_id, revision, batch_id, questions, authorized, budgetAvailable, verifyDraft, profile,
  ...handoff
}) {
  checkHandoffRoot(dataRoot);
  const key = { dataRoot, job_id };
  const before = readJob(key);
  if (!before || before.revision !== revision || authorized !== true || budgetAvailable !== true) {
    throw new Error('Application needs a current, authorized job');
  }
  const trusted = structuredClone(profile ?? null);
  const recovered = await reconcileQuestions({ dataRoot });
  const reconciled = revision + recovered.filter(id => id === job_id).length;
  const native = questions === undefined
    ? { readInputs: handoff.readInputs, isAuthorized: handoff.isAuthorized ?? (() => true) } : null;
  const collect = (revision, questions) => collectQuestions({
    ...key, revision, batch_id, questions, authorized, budgetAvailable, verifyDraft, native,
    match: (item, grant) => matchQuestion(item, grant, { profile: trusted }),
  });
  const state = questions === undefined ? readJob(key) : await collect(reconciled, questions);
  if (questions === undefined && state?.revision !== reconciled) throw new Error('Stale handoff');
  if (state.status === 'needs_input') {
    return { status: state.status, revision: state.revision, reason: 'answers_unavailable',
      location: { report_num: state.report_num }, counts: { submitEvents: 0, submitRequests: 0 } };
  }
  return runHandoff({ ...handoff, ...key, revision: state.revision }, questions === undefined ? collect : undefined);
}

/**
 * Trusted worker API, never a request body. Each call (including a restart)
 * needs the current T01 revision and two fresh readers:
 * - checkEmployer(employerUrl): check-liveness verdict {url, result, code}
 *   plus {sameRole:true, complete:true, jd, formUrl} from that employer.
 * - readInputs({dataRoot, job_id}): T01 source digests (resume, profile,
 *   experience, evidence, contact, template); JD and T06 are checked here.
 * Optional formVariant: 'legend-select' recognizes a fieldset containing
 * only a legend and one native select. Opt in per run, including on resume.
 *
 * Returns the new job status, reason, location and submission counters. A
 * ready result owns a review-only window: await close() when done, or await
 * closed for user dismissal or 15-minute expiry. No tracker writes. Resume a
 * paused job explicitly; changed JDs need a new reservation.
 */
export async function prepareHandoff(request) {
  checkHandoffRoot(request.dataRoot);
  return runHandoff(request);
}

async function runHandoff({
  dataRoot, job_id, revision, employerUrl, checkEmployer, readInputs, rehearsalServer, formVariant,
  isAuthorized = () => true,
}, collect) {
  const key = { dataRoot, job_id };
  let state = readJob(key);
  if (!state || state.revision !== revision || state.step !== 'form' ||
      !['queued', 'ready'].includes(state.status) || state.verified.evaluate.score < 4.5 ||
      !state.verified.review?.approved) throw new Error('Handoff needs a current, approved form job');
  const counts = { submitEvents: 0, submitRequests: 0 };
  const location = { report_num: state.report_num };
  const result = reason => ({ status: state.status, revision: state.revision, reason, location, counts });
  let writing = false;
  async function transition(action, extra) {
    // Never turn an uncertain T01 write into a second completion.
    writing = true;
    state = await updateJob({ ...key, revision: state.revision, attempt_id: state.attempt_id,
      action, inputs: state.inputs, ...extra });
    writing = false;
  }

  // Withdraw any previous ready proof before doing async work. Recover also
  // checks the actual report, tracker, PDF bytes, index and review binding.
  await transition('recover');
  if (state.next !== 'read_form') return result(state.error ?? state.next);
  // T06 only updates queued jobs. Until discovery finishes, all work is
  // read-only and the collection CAS fences concurrent owners.
  if (!collect) await transition('start', { executor: 'handoff' });

  let inputs = state.inputs;
  let browser;
  let keepOpen = false;
  const close = async () => browser?.close();
  async function stop(reason, field) {
    if (field) location.field = field;
    await transition(state.status === 'running' ? 'complete' : 'recover', { inputs });
    if (state.status === 'queued' && state.step === 'form') {
      const pause = ['unconfirmed', 'closed', 'form_unavailable', 'session_expired', 'inputs_unavailable', 'not_authorized'];
      await transition(pause.includes(reason) ? 'pause' : 'needs_input');
    }
    return result(reason);
  }

  async function verifyEmployer(previousForm) {
    let posting;
    try { posting = await checkEmployer(employerUrl); } catch { return 'unconfirmed'; }
    if (posting?.url !== employerUrl) return 'unconfirmed';
    if (isClosureEvidence(posting)) return 'closed';
    if (posting.result !== 'active' || posting.sameRole !== true || posting.complete !== true ||
        typeof posting.jd !== 'string' || !posting.jd.trim() || isTruncatedJd(posting.jd)) return 'unconfirmed';
    inputs = { ...inputs, jd: digest(posting.jd.trim()) };
    if (inputs.jd !== state.inputs.jd) return 'jd_changed';
    const form = posting.formUrl ?? employerUrl;
    if ((previousForm && form !== previousForm) || !await allowed(form, rehearsalServer)) return 'unconfirmed';
    location.url = form;
    if (await unsupportedInAppAts(form, { handoffHosts: handoffHosts(dataRoot) })) return 'unsupported_platform';
  }

  async function verifySources() {
    if (!isAuthorized()) return 'not_authorized';
    let current;
    try { current = await readInputs(key); } catch { return 'inputs_unavailable'; }
    const { jd, questions, answers } = state.inputs;
    const candidate = { ...current, jd, questions, answers };
    if (!validInputs(candidate)) return 'inputs_unavailable';
    inputs = candidate;
    if (staleSteps(state.inputs, inputs).length) return 'inputs_changed';
    if (readJob(key)?.revision !== state.revision) throw new Error('Stale handoff');
    const plan = inspectArtifacts({ dataRoot, state, inputs });
    if (plan.next !== 'read_form') return plan.error ?? plan.next;
  }

  try {
    if (!isAuthorized()) return await stop('not_authorized');
    if (postingFingerprint(employerUrl, inputs.jd) !== state.fingerprint ||
        !await allowed(employerUrl, rehearsalServer, true)) return await stop('employer_required');
    location.url = employerUrl;
    if (await unsupportedInAppAts(employerUrl, { handoffHosts: handoffHosts(dataRoot) })) {
      return await stop('unsupported_platform');
    }
    const postingIssue = await verifyEmployer();
    if (postingIssue) return await stop(postingIssue);
    const sourceIssue = await verifySources();
    if (sourceIssue) return await stop(sourceIssue);
    let answers = answersForJob({ ...key, handoff: true });
    if (!collect && !answers) return await stop('answers_unavailable');

    const options = JSON.parse(scope('launch-options'));
    try {
      const { chromium } = await import('playwright');
      browser = await chromium.launch(options);
    } catch {
      return { ...await stop('playwright_unavailable'), message: 'Paste the questions or share a screenshot.' };
    }
    if (!isAuthorized()) return await stop('not_authorized');
    const session = await readNativeForm(browser, location.url, counts);
    if (session.reason) return await stop(session.reason);
    const page = browser.contexts()[0].pages()[0];
    if (!page || page.isClosed()) return await stop('session_expired');
    if (await page.locator('[data-sitekey], .g-recaptcha, .h-captcha, input[name*="captcha" i]').count()) {
      return await stop('unsupported_form');
    }
    const first = await readHandoffFields(session, formVariant);
    if (first.reason) return await stop(first.reason);
    if (collect) {
      // The gate checks *all* labels, hints, options and the résumé slot
      // before reporting unanswered controls. Never persist unsafe text.
      const gate = matchHandoffFields(first.fields, answers ?? []);
      if (gate.reason && !['new_required', 'questions_changed'].includes(gate.reason)) {
        return await stop(gate.reason, gate.field);
      }
      const issue = await verifySources();
      if (issue) return await stop(issue);
      if (!answers || gate.reason || digest(JSON.stringify(gate.questions)) !== inputs.questions) {
        const questions = first.fields.filter(field => field.type !== 'file').map(handoffQuestion);
        writing = true;
        state = await collect(state.revision, questions);
        writing = false;
        inputs = state.inputs;
        if (state.status === 'needs_input') return result('answers_unavailable');
        answers = answersForJob({ ...key, handoff: true });
        if (!answers) return await stop('answers_unavailable');
      }
      await transition('start', { executor: 'handoff' });
    }
    const match = matchHandoffFields(first.fields, answers);
    if (match.reason) return await stop(match.reason, match.field);
    if (digest(JSON.stringify(match.questions)) !== inputs.questions) return await stop('questions_changed');

    const stale = await verifySources();
    if (stale) return await stop(stale);
    const path = resolveInsideProject(dataRoot, state.expected.pdf);
    const buffer = readFileSync(path);
    const reviewedPdf = state.verified.review.pdf_sha256;
    if (digest(buffer) !== reviewedPdf) return await stop('attachment_mismatch');
    if (readJob(key)?.revision !== state.revision || !answersForJob({ ...key, handoff: true })) {
      return await stop('answers_unavailable');
    }
    await session.fill(first.fields, answers, { name: basename(path), mimeType: 'application/pdf', buffer });

    const changed = await verifyEmployer(location.url);
    if (changed) return await stop(changed);
    const last = await readHandoffFields(session, formVariant);
    if (last.reason) return await stop(last.reason);
    const latest = await verifySources();
    if (latest) return await stop(latest);
    return await withHandoffAnswers(key, async fresh => {
      if (!fresh) return stop('answers_unavailable');
      const checked = verifyHandoffReadback({ ...last, answers: fresh, reviewedPdf });
      if (checked.reason) return stop(checked.reason, checked.field);
      const questions = digest(JSON.stringify(checked.questions));
      if (questions !== inputs.questions) return stop('questions_changed');
      const form = {
        checked: true, session_valid: last.sessionValid, report_num: state.report_num,
        fingerprint: postingFingerprint(employerUrl, inputs.jd), version: inputVersion('form', inputs),
        pdf_sha256: digest(buffer), attachment: checked.attachment, questions, answers: inputs.answers,
      };
      if (!isAuthorized()) return stop('not_authorized');
      if (!browser.isConnected() || page.isClosed() || page.url() !== location.url) return stop('session_expired');
      await transition('complete', { inputs, observations: { form } });
      if (state.status !== 'ready') return result(state.error ?? state.next);
      if (!browser.isConnected() || page.isClosed() || page.url() !== location.url) return stop('session_expired');
      const window = reviewWindow(browser, page, key, state);
      keepOpen = true;
      return { ...result(null), ...window };
    });
  } catch (error) {
    if (writing || !['queued', 'running'].includes(state.status) || readJob(key)?.revision !== state.revision) throw error;
    return await stop('form_unavailable');
  } finally {
    if (!keepOpen) await close();
  }
}
