/** Free, local triage only. A selection is neither a score nor permission to spend. */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { resolveInsideProject } from '../../apply-scope.mjs';
import { parseReportFilename } from '../../check-jd-archive.mjs';
import { confirmAtEmployer, titleSimilarity } from '../../confirm-at-employer.mjs';
import { jaccardSimilarity } from '../../jd-similarity.mjs';
import { classifyYears, parseYearsRequirement, resolveExperienceFilter } from '../../jd-years.mjs';
import { installLivenessRouteGuard, newLivenessPage, rejectPrivateOrInvalid } from '../../liveness-browser.mjs';
import { classifyLiveness, isClosureEvidence } from '../../liveness-core.mjs';
import { getCodeRoot, isPluginInstallCopy, rawTrackerPath } from '../../path-resolver.mjs';
import { extractJdComp, profileFloor, scoreComp } from '../../prescore.mjs';
import { resolveHost as builtinHost } from '../../providers/builtin.mjs';
import {
  appendUnrecordedToScanHistory, buildContentFilter, buildCountryEligibilityFilter, buildEmploymentTypeFilter,
  buildSalaryFilter, buildTitleGate, buildVisaFilter, buildWorkplaceFilter, countryEligibilityText,
  loadBlacklist, matchedTitleKeywords, scanHistoryPolicy, seenJobKey, visaFilterText,
} from '../../scan.mjs';
import { detectColumns, extractTrackerReportNumbers, parseTrackerRow } from '../../tracker-parse.mjs';
import { isAggregatorUrl } from '../../url-key.mjs';
import { getProfilePath } from '../../web/src/lib/core/profile-path.mjs';
import { isTruncatedJd } from '../../web/src/lib/jd-prefetch.mjs';
import { MAX_JD_CHARS, validateJdText } from '../../web/src/lib/jd-source.mjs';
import { createAdmissionGate } from '../admission-gate.mjs';
import { browserLaunchOptions } from '../browser-launch.mjs';
import { reportIsSuspicious } from '../eval-evidence.mjs';
import { fitTargetsFromProfile } from '../inbox-rank.mjs';
import { candidateSkills, matchJob } from '../job-match.mjs';
import { linkedInCanonicalKey } from '../linkedin-url.mjs';
import { localToday } from '../local-today.mjs';
import { machineSummarySection } from '../machine-summary-section.mjs';
import { postingFactsForUrl, postingFactsIndex } from '../posting-facts.mjs';
import { buildStaffingAgencyFilter } from '../staffing-agency-filter.mjs';
import { loadYaml } from '../yaml-document.mjs';
import { hasLowFitOverride } from './overview.mjs';
import { guardLinkedInPosting } from './preflight.mjs';
import { employerUrlKey, inspectArtifacts } from './recovery.mjs';
import { digest, listJobs, postingFingerprint, readJob } from './state.mjs';

const execute = promisify(execFile);
const text = value => typeof value === 'string' ? value.trim() : '';
const usable = jd => validateJdText(jd).ok && !isTruncatedJd(jd);
const linkedin = host => /(^|\.)linkedin\.com\.*$/i.test(host);

function publicUrl(url) {
  if (!/^https:\/\/[^\s\\]+$/i.test(url) || rejectPrivateOrInvalid(url)) return false;
  const parsed = new URL(url);
  return !parsed.username && !parsed.password;
}

export function employerUrl(url) {
  if (!publicUrl(url) || isAggregatorUrl(url)) return false;
  const host = new URL(url).hostname.replace(/\.+$/, '');
  return !linkedin(host) && !/(^|\.)(instahyre\.com|cutshort\.io|internshala\.com|naukri\.com)$/.test(host)
    && builtinHost(host) === null;
}

async function cli(dataRoot, script, args) {
  const options = {
    cwd: getCodeRoot(), encoding: 'utf8', timeout: 60_000, maxBuffer: 2_000_000,
    env: { ...process.env, CAREER_OPS_ROOT: dataRoot }, windowsHide: true,
  };
  try {
    const result = await execute(process.execPath, [script, ...args], options);
    return { ...result, code: 0 };
  } catch (error) {
    if (error.code === 1 && !error.killed) return error;
    throw error;
  }
}

async function cleanPosting(dataRoot, raw) {
  const dir = resolveInsideProject(dataRoot, `.posting-guard-${randomUUID()}`);
  mkdirSync(dir, { mode: 0o700 });
  try {
    const input = join(dir, 'posting.txt');
    const output = join(dir, 'clean.txt');
    writeFileSync(input, raw, { mode: 0o600, flag: 'wx' });
    const { code, stdout } = await cli(dataRoot, 'posting-guard.mjs', ['--in', input, '--out', output, '--json']);
    if (code !== 0) throw new Error('Posting guard failed');
    const { instruction_shaped, verdict } = JSON.parse(stdout);
    // The CLI flags visible instructions but deliberately leaves them in its
    // output. With no human reader here, withhold those lines from the model.
    const flagged = new Set(instruction_shaped.map(item => item.excerpt));
    const cleanJd = readFileSync(output, 'utf8').split('\n')
      .filter(line => !flagged.has(line.trim().slice(0, 200))).join('\n');
    return { cleanJd, guard: { verdict, labels: instruction_shaped.map(item => item.label) } };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// No guest API, generic liveness probe, or retry against LinkedIn. T02 records
// the attempt before calling here. Only a visible description is usable.
async function linkedInAttempt(url) {
  const { chromium } = await import('../hardened-chromium.mjs');
  const browser = await chromium.launch(browserLaunchOptions({ headless: true }));
  try {
    const page = await newLivenessPage(browser);
    await installLivenessRouteGuard(page);
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    const status = response?.status();
    const read = async () => {
      if ([404, 410].includes(status)) return { closedEvidence: 'http_gone' };
      const finalUrl = page.url();
      const bodyText = await page.locator('body').innerText({ timeout: 1000 });
      const live = classifyLiveness({ status, requestedUrl: url, finalUrl, bodyText });
      if (isClosureEvidence(live)) return { closedEvidence: live.code };
      if (!response?.ok() || linkedInCanonicalKey(url) !== linkedInCanonicalKey(finalUrl)
          || ['bot_challenge', 'sign_in_required', 'access_blocked'].includes(live.code)) return {};
      const body = page.locator('.description__text .show-more-less-html__markup, .jobs-description__content, #job-details').first();
      const jd = await body.isVisible() && await body.innerText({ timeout: 1000 });
      if (usable(jd)) return { complete: true, text: jd };
      return null;
    };
    const initial = await read();
    if (initial) return initial;
    await page.waitForTimeout(4000);
    return await read();
  } finally {
    await browser.close();
  }
}

async function verifyPosting(posting, { run, portalsText, historyPath }) {
  // Defer the API check to check-liveness: it handles both rungs, and never
  // falls through to a browser after an uncertain API response.
  const found = await confirmAtEmployer(posting, { portalsText, historyPath, checkLiveness: () => null });
  const url = found.employerUrl;
  if (!employerUrl(url)) return { ...found, live: 'unknown' };
  const probe = await run('check-liveness.mjs', ['--no-record', '--no-fallback', url]);
  const counts = probe.stdout?.match(/^Results: (\d+) active  (\d+) expired  (\d+) uncertain /m);
  const live = counts?.[2] === '1' && probe.code === 1 ? 'closed'
    : counts?.[1] === '1' && probe.code === 0 ? 'open' : 'unknown';
  const direct = found.verdict === 'employer_url';
  if (live !== 'open') return { ...found, live, sameRole: direct };
  const page = await run('browser-extract.mjs', ['--mode', 'jd', '--max-chars', String(MAX_JD_CHARS), url]);
  if (page.code !== 0) return { ...found, live: 'unknown' };
  const { url: finalUrl, title, text: jd } = JSON.parse(page.stdout);
  const sameTitle = titleSimilarity(posting.title, title) === 1;
  const samePage = employerUrl(finalUrl) && employerUrlKey(finalUrl) === employerUrlKey(url);
  // A board title alone (even an exact one) is not proof of the same role.
  const sameListing = direct || (usable(posting.jd) ? jaccardSimilarity(posting.jd, jd) >= 0.8
    : found.match === 'origin' && `${title}\n${jd}`.toLowerCase().includes(posting.company.toLowerCase()));
  return { ...found, live, jd, sameRole: sameTitle && samePage && sameListing };
}

function optional(path) {
  try { return readFileSync(path, 'utf8'); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return '';
  }
}

// An inbox item is already in scan-history by design. Suppress tracked copies
// instead, except for T01's own evaluations: they may need a missing step or
// a new JD version. T02 is the authority on whether that work is complete.
function trackedCopies(dataRoot) {
  const tracker = optional(resolveInsideProject(dataRoot, rawTrackerPath(dataRoot)));
  const seen = new Set();
  if (!tracker.trim()) return seen;
  const lines = tracker.split(/\r?\n/);
  const columns = detectColumns(lines);
  if (!columns) throw new Error('Unrecognized application tracker');
  const jobs = new Map(listJobs({ dataRoot }).map(job => [job.report_num, job]));
  for (const line of lines) {
    const row = parseTrackerRow(line, columns);
    if (!row?.url) continue;
    const numbers = extractTrackerReportNumbers(row.report, row.notes);
    const current = numbers.length === 1 && jobs.get(numbers[0]);
    if (current && row.status === 'Evaluated' && publicUrl(row.url)
        && postingFingerprint(row.url, current.inputs.jd) === current.fingerprint) continue;
    seen.add(seenJobKey(employerUrlKey(row.url)));
  }
  return seen;
}

function policyFor(dataRoot) {
  const path = name => resolveInsideProject(dataRoot, name);
  const portalsText = optional(path(process.env.CAREER_OPS_PORTALS || 'portals.yml'));
  const config = loadYaml(portalsText) ?? {};
  const profile = loadYaml(optional(path(getProfilePath(dataRoot)))) ?? {};
  const historyPath = path(process.env.CAREER_OPS_SCAN_HISTORY || 'data/scan-history.tsv');
  const history = postingFactsIndex(optional(historyPath), '');
  const blacklist = loadBlacklist(path(process.env.CAREER_OPS_BLACKLIST || 'data/blacklist.md'));
  const candidate = {
    targets: fitTargetsFromProfile(profile).roles,
    skills: candidateSkills([optional(path('resume.md'))]),
  };
  const content = buildContentFilter(config.content_filter);
  const titleGate = buildTitleGate(config.title_filter, content);
  const gate = createAdmissionGate({ config, seen: trackedCopies(dataRoot), blacklist, titleFilter: title => titleGate(title) !== 'reject' });
  const employment = buildEmploymentTypeFilter(config.employment_type_filter);
  const workplace = buildWorkplaceFilter(config.workplace_filter);
  const salary = buildSalaryFilter(config.salary_filter);
  const floor = profileFloor(profile);
  const agency = buildStaffingAgencyFilter(config.staffing_agency_filter);
  const country = buildCountryEligibilityFilter(config.country_eligibility_filter, profile.location?.country);
  const visa = buildVisaFilter(config.visa_filter);
  const experience = resolveExperienceFilter(config.experience_filter, profile.candidate?.years_of_experience);
  function before(offer) {
    const reason = gate.check({ ...offer, url: employerUrlKey(offer.url) });
    if (reason) return reason === 'seen' ? 'duplicate' : reason;
    if (agency(offer)) return 'agency_confirmation';
    if (!employment(offer.employmentType) || !workplace(offer.workplaceType)
        || !salary(offer.salary) || offer.requirementsMet === false) return 'requirements';
    if (experience.reason || offer.requirementsMet === null || offer.pendingConditions?.length) return 'conditions_pending';
  }
  function after(job) {
    if (/\b(?:on behalf of (?:our|a) client|our client is (?:hiring|looking|seeking))\b/i.test(job.description)) return 'agency_confirmation';
    if (floor && scoreComp(extractJdComp(job.description), floor).score === 1) return 'compensation';
    if (!country(countryEligibilityText(job))) return 'country_eligibility';
    if (!visa(visaFilterText(job))) return 'visa';
    if (!content(job.description, matchedTitleKeywords(job.title, config.title_filter),
      { titleMissed: titleGate(job.title) === 'rescue' })) return 'content';
    if (experience.enabled && experience.action === 'drop'
        && classifyYears(parseYearsRequirement(job.description), experience) === 'out') return 'experience';
  }
  return { portalsText, historyPath, history, config, candidate, before, after };
}

function order(a, b) {
  const first = value => Number.isFinite(Date.parse(value)) ? Date.parse(value) : Infinity;
  const compare = (x, y) => x < y ? -1 : x > y ? 1 : 0;
  return first(a.firstSeen) - first(b.firstSeen) || compare(a.id, b.id) || compare(a.url, b.url);
}

/**
 * Trusted worker API. Pass T03's remaining limit and the same roundId across
 * retries. Offers are data: {url, title, company, location?, id?, firstSeen?,
 * jd?, employerUrl?}. Only trusted adapters can establish liveness and identity:
 * verify({url, title, company, jd, origin}) -> {verdict, employerUrl, sameRole,
 * live, jd} (T02), attempt(url) -> {complete, text} or {closedEvidence}.
 * run(script, args) substitutes only the public website readers, not the guard.
 */
export async function selectOffers({ dataRoot, offers, limit, roundId, verify, attempt = linkedInAttempt,
  run = (script, args) => cli(dataRoot, script, args) }) {
  if (!isAbsolute(dataRoot) || isPluginInstallCopy(dataRoot) || !Array.isArray(offers)
      || !Number.isSafeInteger(limit) || limit < 0 || !text(roundId)) throw new Error('Invalid admission round');
  const policy = policyFor(dataRoot);
  const check = verify ?? (posting => verifyPosting(posting, { portalsText: policy.portalsText, historyPath: policy.historyPath, run }));
  const ranked = [];
  const blocked = [];
  const entries = offers.map(offer => {
    const url = text(offer?.url);
    const id = Number.isSafeInteger(offer?.id) ? String(offer.id) : text(offer?.id) || url;
    const firstSeen = postingFactsForUrl(policy.history, url)?.firstSeen || text(offer?.firstSeen ?? offer?.first_seen);
    return { ...offer, url, id, firstSeen, title: text(offer?.title), company: text(offer?.company) };
  }).sort(order);
  for (const offer of entries) {
    const { url, id, firstSeen, company, title, jd } = offer;
    const block = (reason, details = {}) => blocked.push({ id, url, reason, ...details });
    try {
      if (!publicUrl(url)) { block('invalid_url'); continue; }
      const refusal = policy.before(offer);
      if (refusal) { block(refusal); continue; }
      if (!company || company === '?' || /^(unknown|confidential|undisclosed|vertraulich|anonym)\b/i.test(company)) {
        block('unidentified');
        continue;
      }
      if (!title) { block('unscorable'); continue; }
      const origin = text(offer.employerUrl ?? offer.origin);
      if (origin && !employerUrl(origin)) { block('unconfirmed'); continue; }
      let proof;
      let originalUrl = url;
      if (linkedin(new URL(url).hostname)) {
        const result = await guardLinkedInPosting({
          dataRoot, roundId, url, company, title, jd, employerUrl: origin, attempt,
          closedEvidence: offer.closedEvidence,
          confirmEmployer: async posting => (proof = await check(posting)),
        });
        originalUrl = result.originalUrl;
        if (result.status === 'pending' || result.status === 'closed') {
          block(result.status, { originalUrl, requeue: false, detail: result.reason });
          continue;
        }
      } else {
        proof = await check({ url, company, title, jd, origin });
      }
      if (proof?.verdict === 'board_without_role' && proof.complete === true) {
        await appendUnrecordedToScanHistory([{ url, title, company, source: 'automation' }], localToday(), 'skipped_expired',
          { historyPath: policy.historyPath, historyPolicy: scanHistoryPolicy(policy.config) });
        block('stale');
        continue;
      }
      if (proof?.verdict === 'unidentified') { block('unidentified'); continue; }
      if (proof?.sameRole !== true || !['found', 'employer_url'].includes(proof.verdict)
          || !employerUrl(proof.employerUrl)) { block('unconfirmed'); continue; }
      if (proof.live === 'closed') { block('closed'); continue; }
      if (proof.live !== 'open' || !usable(proof.jd)) { block('unconfirmed'); continue; }
      const canonical = proof.employerUrl;
      if (seenJobKey(employerUrlKey(canonical)) !== seenJobKey(employerUrlKey(url))) {
        const reason = policy.before({ ...offer, url: canonical, listingKey: undefined });
        if (reason) { block(reason); continue; }
      }
      const verbatimJd = proof.jd;
      let guarded;
      try { guarded = await cleanPosting(dataRoot, verbatimJd); } catch { block('guard_failed'); continue; }
      if (!usable(guarded.cleanJd)) { block('jd_unavailable'); continue; }
      const job = { ...offer, url: canonical, description: guarded.cleanJd };
      const reason = policy.after(job);
      if (reason) { block(reason); continue; }
      const match = matchJob(job, policy.candidate);
      if (!match || !Number.isFinite(match.score)) { block('unscorable'); continue; }
      ranked.push({
        id, firstSeen, company, title, location: text(offer.location), originalUrl, url: canonical,
        workplaceType: offer.workplaceType, employmentType: offer.employmentType, salary: offer.salary,
        verbatimJd, ...guarded, match, fingerprint: postingFingerprint(canonical, digest(verbatimJd.trim())),
      });
    } catch {
      block('unconfirmed');
    }
  }
  ranked.sort((a, b) => b.match.score - a.match.score
    || Number(b.match.basis === 'skills') - Number(a.match.basis === 'skills') || order(a, b));
  return { selected: ranked.slice(0, limit), deferred: ranked.slice(limit), blocked };
}

// A valid score can coexist with a hard stop. Inspect only the bound report's
// header and Machine Summary, never approval-like prose in its archived JD.
function reportCondition(dataRoot, state) {
  const dir = resolveInsideProject(dataRoot, 'reports');
  const names = readdirSync(dir).filter(name => parseReportFilename(name)?.reportNum === state.report_num);
  if (names.length !== 1) return 'report_changed';
  const report = readFileSync(resolveInsideProject(dir, names[0]), 'utf8');
  if (digest(report) !== state.verified.evaluate.sha256) return 'report_changed';
  const header = report.split(/^##\s/m, 1)[0];
  const block = machineSummarySection(report).match(/^##[ \t]*Machine Summary\s+```(?:yaml|yml)?\s*\n([\s\S]*?)\n```/i);
  const summary = block && loadYaml(block[1]);
  if (summary?.hard_stops?.length) return 'hard_stop';
  if (reportIsSuspicious(header) || summary?.legitimacy_tier === 'Suspicious') return 'suspicious';
  if (/^\*\*Verification:\*\*\s*(?:unconfirmed|pending|closed|uncertain)\b/im.test(header)
      || summary?.needs_confirmation || summary?.pending_conditions?.length) return 'conditions_pending';
  return null;
}

/** Recheck the current T01 snapshot and its artifacts, never a display score,
 * free match, model response, or public cache. T03 still gates every call. */
export function nextAction({ dataRoot, state, source }) {
  const stop = (reason, score = null) => ({ action: 'stop', reason, score });
  if (!['manual', 'scheduled'].includes(source)) return stop('invalid_source');
  if (!Number.isFinite(state?.verified?.evaluate?.score)) return stop('no_score');
  const current = readJob({ dataRoot, job_id: state.job_id });
  if (!current || current.revision !== state.revision || current.fingerprint !== state.fingerprint
      || current.report_num !== state.report_num) return stop('stale');
  if (current.status !== 'queued' || current.error) return stop(current.error || current.status);
  const plan = inspectArtifacts({ dataRoot, state: current, inputs: current.inputs });
  if (plan.error || plan.next !== current.next) return stop(plan.error || 'recover');
  const score = plan.verified.evaluate?.score;
  if (!Number.isFinite(score) || score !== current.verified.evaluate?.score) return stop('no_score');
  if (!plan.verified.track) return stop('tracking_required', score);
  const reason = reportCondition(dataRoot, current);
  if (reason) return stop(reason, score);
  if (score < 4 && !hasLowFitOverride({ dataRoot, state: current, source })) return stop('low_fit', score);
  if (plan.next === 'repair_index') return stop('repair_index', score);
  if (plan.step === 'form' && (score < 4.5 || !plan.verified.review?.approved)) return stop('cv_only', score);
  return { action: plan.step, reason: null, score };
}
