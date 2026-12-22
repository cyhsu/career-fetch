import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import nodeTest from 'node:test';
import { chromium } from 'playwright';
import { toolRequired } from './required-tools.mjs';

const hasWeb = existsSync(new URL('../web/src/', import.meta.url));
const test = hasWeb ? nodeTest : nodeTest.skip;
const { authorizeSchedule, configureBudget, readBudget, reserveCall, revokeSchedule } =
  hasWeb ? await import('../lib/automation/budget.mjs') : {};
const { claimWork } = hasWeb ? await import('../lib/automation/claims.mjs') : {};
const { overviewAction, readOverview } = hasWeb ? await import('../lib/automation/overview.mjs') : {};
const { createJob, digest, inputDigests, inputVersion, postingFingerprint, readJob, updateJob } =
  hasWeb ? await import('../lib/automation/state.mjs') : {};
const { renderForReview, reviewDirectory, reviewSources } = hasWeb ? await import('../lib/automation/review-render.mjs') : {};
const { runCvReview } = hasWeb ? await import('../lib/automation/review.mjs') : {};

const lines = ['Supported dashboard tests.', 'Used Example Tools.', 'Supported release testing.', 'Reviewed releases.'];
const claim = line => ({ line, source: 'resume.md', text: lines[line - 1] });
function fixture(t) {
  const dataRoot = resolve(`.review-test-${randomUUID()}`);
  mkdirSync(join(dataRoot, 'modes'), { recursive: true });
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));
  for (const key of ['TMPDIR', 'TMP', 'TEMP', 'CAREER_OPS_PROFILE', 'CAREER_OPS_TRACKER', 'CAREER_OPS_BATCH_STATE']) {
    const previous = process.env[key];
    process.env[key] = key.startsWith('CAREER_OPS_') ? '' : dataRoot;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  writeFileSync(join(dataRoot, 'resume.md'), lines.join('\n'));
  writeFileSync(join(dataRoot, 'modes/_custom.md'), '- Web CV review: on\n');
  return {
    dataRoot, job_id: 'fixture', claims: [claim(1), claim(2)], jd: 'Test the billing platform with Kubernetes.',
    cli: { spec: { id: 'claude', name: 'Claude' }, binPath: 'unused' },
    budget: { source: 'manual', billing: 'metered' },
  };
}

function render({ directory, html }) {
  const path = join(directory, 'cv.pdf');
  writeFileSync(path, html);
  return { path, pages: 1, pdf_sha256: digest(html) };
}
const request = prompt => JSON.parse(prompt.split('\n').at(-1));
const reply = obj => ({ code: 0, buf: JSON.stringify(obj), usage: { tokens: 32, cost_usd: 0.01 } });
const clear = ({ version }) => ({ version, scope: 'full', notes: 'Checked all paragraphs.', verdict: 'clear', issues: [] });
const revise = input => ({ ...clear(input), verdict: 'revise', issues: [{
  paragraph: 1, original: input.paragraphs[0], missingEvidence: 'Specific test coverage',
  severity: 'major', suggestion: 'Use the exact supported description.',
}] });
const edit = (input, replacement) => ({ version: input.version,
  edits: [{ paragraph: 1, original: input.issues[0].original, replacement }] });

test('first full clearance stops; no revision is bought or published', async t => {
  const args = fixture(t);
  const services = { render, run: ({ prompt }) => reply(clear(request(prompt))) };
  const result = await runCvReview(args, services);
  assert.equal(result.approved, true);
  assert.equal((await runCvReview(args, services)).reason, 'duplicate_attempt');
  assert.equal(readBudget(args).used, 1);
  assert.equal(existsSync(join(args.dataRoot, 'data/pdf-index.tsv')), false);
});

test('an independent process gets no tools or session and reports actual usage', {
  skip: process.platform === 'win32',
}, async t => {
  const args = fixture(t);
  args.cli.binPath = join(args.dataRoot, 'synthetic-reviewer');
  writeFileSync(args.cli.binPath, `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] !== '-p' || !args.includes('--strict-mcp-config') || !args.includes('--no-session-persistence')
  || args[args.indexOf('--tools') + 1] !== '' || !args[args.indexOf('--disallowedTools') + 1].includes('Bash')) throw new Error('Expected read-only review');
const { version } = JSON.parse(args[1].split('\\n').at(-1));
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.1,
  usage: { input_tokens: 48, output_tokens: 17 },
  result: JSON.stringify({ version, scope: 'full', verdict: 'clear', issues: [], notes: 'Checked.' }) }));
`, { mode: 0o700 });
  const result = await runCvReview(args, { render });
  assert.equal(result.approved, true, result.reason);
  assert.equal(readBudget(args).tokens, 65);
  assert.equal(readBudget(args).cost_usd, 0.1);
});

test('local replacement preserves unrelated markup and permits a later full clearance', async t => {
  const args = fixture(t);
  args.html = `<main><p class="one">${lines[0]}</p>\n<p class="two">${lines[1]}</p></main>`;
  const result = await runCvReview(args, { render, run({ step, prompt }) {
    const input = request(prompt);
    if (step === 'revise') return reply(edit(input, claim(3)));
    return reply(input.paragraphs[0] === lines[0] ? revise(input) : clear(input));
  } });
  assert.equal(result.approved, true, result.reason);
  assert.equal(readFileSync(result.path, 'utf8'), args.html.replace(lines[0], lines[2]));
  assert.equal(readBudget(args).used, 3);
});

test('edits touch only cited paragraphs; every approval attempt rechecks the full new document', async t => {
  const args = fixture(t);
  const reviews = [];
  const result = await runCvReview(args, { render, run({ prompt, step }) {
    const input = request(prompt);
    if (step === 'revise') return reply(edit(input, claim(reviews.length + 2)));
    reviews.push(input.paragraphs);
    return reply(revise(input));
  } });
  assert.equal(result.reason, 'round_limit');
  assert.deepEqual(reviews, [1, 3, 4].map(n => [claim(n).text, claim(2).text]));
  const budget = readBudget(args);
  assert.deepEqual(budget.calls.map(c => c.step), ['review', 'revise', 'review', 'revise', 'review']);
  assert.equal(budget.tokens, 160);
  assert.equal(budget.active, 0);
  const versions = new Set();
  for (const [index, round] of result.rounds.entries()) {
    versions.add(round.version);
    assert.equal(round.diff.length, Number(index > 0));
    assert.equal(digest(readFileSync(round.path)), round.pdf_sha256);
    assert.equal(JSON.parse(readFileSync(join(result.directory, `v${index + 1}`, 'review.json'))).version, round.version);
  }
  assert.equal(versions.size, 3);
});

test('truncation, partial clearance, inconsistent verdict, stale phrase/version never authorize an edit', async t => {
  const args = fixture(t);
  for (const broken of [
    () => ({ code: 0, buf: '{"verdict":"clear","notes":"ok","issues":[' }),
    input => reply({ ...clear(input), scope: 'partial' }),
    input => reply({ ...revise(input), verdict: 'clear' }),
    input => reply({ ...revise(input), version: '0'.repeat(64) }),
    input => reply({ ...revise(input), issues: [{ ...revise(input).issues[0], original: lines[1] }] }),
  ]) {
    const result = await runCvReview({ ...args, job_id: randomUUID() }, { render, run: ({ prompt }) => broken(request(prompt)) });
    assert.equal(result.reason, 'invalid_review');
  }
  assert.deepEqual(readBudget(args).calls.map(c => c.step), Array(5).fill('review'));
});

test('revisions must match original/version, stay local and re-prove every assertion', async t => {
  const args = fixture(t);
  for (const [reason, change] of [
    ['invalid_revision', obj => { obj.edits[0].original = lines[1]; }],
    ['invalid_revision', obj => { obj.version = 'f'.repeat(64); }],
    ['invalid_revision', obj => { obj.edits[0].paragraph = 2; }],
    ['unsupported_claim', obj => { obj.edits[0].replacement.text = 'Built Example Tools.'; }],
    ['unsupported_claim', obj => { obj.edits[0].replacement.text = 'Used Kubernetes.'; }],
  ]) {
    const result = await runCvReview({ ...args, job_id: randomUUID() }, { render, run({ step, prompt }) {
      const input = request(prompt);
      if (step === 'review') return reply(revise(input));
      const changed = edit(input, claim(3));
      change(changed);
      return reply(changed);
    } });
    assert.equal(result.reason, reason);
    assert.equal(result.rounds.length, 1);
  }
});

test('a local rewrite cannot be approved by a partial review; a changed source invalidates a full review', async t => {
  const args = fixture(t);
  const partial = await runCvReview(args, { render, run({ prompt, step }) {
    const input = request(prompt);
    if (step === 'revise') return reply(edit(input, claim(3)));
    return reply(input.paragraphs[0] === lines[0] ? revise(input) : { ...clear(input), scope: 'partial' });
  } });
  assert.equal(partial.reason, 'invalid_review');
  const stale = await runCvReview({ ...args, job_id: 'second' }, { render, run({ prompt }) {
    writeFileSync(join(args.dataRoot, 'resume.md'), 'A user correction.');
    return reply(clear(request(prompt)));
  } });
  assert.equal(stale.reason, 'inputs_changed');
  assert.equal(readFileSync(join(args.dataRoot, 'resume.md'), 'utf8'), 'A user correction.');
});

test('disabled, unfenced, unsupported, unavailable and over-budget reviews stop without rewriting', async t => {
  const args = fixture(t);
  let starts = 0;
  const services = { render, run() { starts++; throw new Error('failed'); } };
  const rule = join(args.dataRoot, 'modes/_custom.md');
  writeFileSync(rule, '<!--\n- Web CV review: on\n-->');
  assert.equal((await runCvReview(args, services)).reason, 'review_disabled');
  writeFileSync(rule, '- Web CV review: on');
  assert.equal((await runCvReview({ ...args, cli: null }, services)).reason, 'read_only_required');
  for (const text of ['Led 200 tests.', 'Chief Test Officer', 'Used Kubernetes.']) {
    const unsupported = await runCvReview({ ...args, claims: [{ ...claim(1), text }] }, services);
    assert.equal(unsupported.reason, 'unsupported_claim');
  }
  assert.equal(starts, 0);
  await configureBudget({ ...args, daily_cap: 1 });
  assert.equal((await runCvReview(args, services)).reason, 'review_unavailable');
  assert.equal((await runCvReview({ ...args, job_id: 'second' }, services)).reason, 'daily_limit');
  assert.equal(starts, 1);
  assert.equal(readBudget(args).active, 0);
});

test('schedule revocation after review blocks the revision before launch', async t => {
  const args = fixture(t);
  args.budget = { source: 'scheduled', schedule_id: 'night', round_id: 'one', billing: 'metered' };
  await configureBudget({ ...args, daily_cap: 8 });
  await authorizeSchedule({ ...args, schedule_id: 'night', accept_costs: true, steps: ['review', 'revise'], round_cap: 1 });
  const result = await runCvReview(args, { render, async run({ prompt }) {
    await revokeSchedule({ ...args, schedule_id: 'night' });
    return reply(revise(request(prompt)));
  } });
  assert.equal(result.reason, 'not_authorized');
  assert.equal(readBudget(args).used, 1);
});

async function reviewJob(t, score = 4.5) {
  const args = fixture(t);
  const { dataRoot, jd } = args;
  const url = 'https://example.invalid/careers/test';
  const inputs = inputDigests({ jd, resume: lines.join('\n'), profile: '', experience: '', evidence: '',
    contact: '', template: '', questions: '', answers: '' });
  const fingerprint = postingFingerprint(url, inputs.jd);
  const job_id = digest(JSON.stringify([fingerprint, inputVersion('evaluate', inputs)]));
  const report = 'reports/017-demo-2026-12-17.md', pdf = 'output/017-demo.pdf';
  const job = await createJob({ dataRoot, job_id, fingerprint, inputs, report_num: 17, expected: { report, pdf } });
  for (const name of ['reports', 'output', 'batch']) mkdirSync(join(dataRoot, name));
  writeFileSync(join(dataRoot, report), `# Evaluation: Demo — Tester\n**URL:** ${url}\n**Score:** ${score}/5\n**Legitimacy:** High Confidence\n\n## Job Description (archived verbatim)\n\n${jd}\n`);
  writeFileSync(join(dataRoot, 'data/applications.md'), [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
    '|---|---|---|---|---|---|---|---|---|---|',
    `| 99 | 2026-12-17 | Demo | Tester | ${score}/5 | Evaluated | ✅ | [017](../${report}) | | ${url} |`,
  ].join('\n'));
  const bytes = '%PDF-1.7\nsynthetic\n%%EOF';
  writeFileSync(join(dataRoot, pdf), bytes);
  writeFileSync(join(dataRoot, 'data/pdf-index.tsv'), `017\t${pdf}\t\ta4\t2026-12-17\tcv\n`);
  const cv = { report_num: 17, render_passed: true, pdf_sha256: digest(bytes), version: inputVersion('cv', inputs) };
  const recovered = await updateJob({ dataRoot, job_id, revision: job.revision, action: 'recover', inputs, observations: { cv } });
  assert.equal(recovered.next, 'review_cv', recovered.error);
  const take = source => claimWork({ dataRoot, inputs, fingerprint, step: 'review', source });
  const options = { ...args, job_id, html: `<p>${lines[0]}</p><p>${lines[1]}</p>` };
  return { options, take, bytes, published: join(dataRoot, pdf) };
}

test('a worker claim binds the review proof to the evaluated posting and existing indexed PDF', async t => {
  const { options, take, bytes } = await reviewJob(t);
  const handle = options.handle = await take();
  assert.equal(handle.claimed, true, handle.reason);
  const services = { render, run: ({ prompt }) => reply(clear(request(prompt))) };
  assert.equal((await runCvReview({ ...options, jd: 'another posting' }, services)).reason, 'wrong_claim');
  const result = await runCvReview(options, services);
  assert.equal(result.approved, true, result.reason);
  const next = await handle.commit(() => {}, { observations: result.observations });
  assert.equal(next.verified.review.pdf_sha256, digest(bytes));
  assert.equal(next.next, 'read_form');
  assert.equal(readBudget(options).used, 1);
});

test('one claim fences and meters two revisions and three complete reviews; only revised bytes can commit', async t => {
  const { options, take, published, bytes } = await reviewJob(t);
  const handle = options.handle = await take();
  const { dataRoot, job_id } = options;
  const reviews = [], comparisons = [], locks = [], debits = [];
  let reads = 0;
  options.budget = { source: 'manual', billing: 'subscription', readPlanUsage() {
    reads++;
    return { rows: [{ percent: 12 }] };
  } };
  const result = await runCvReview(options, {
    render(args) {
      comparisons.push(args.pdf);
      return render({ ...args, html: `%PDF-1.7\n${args.html}` });
    },
    run({ step, prompt }) {
      locks.push([`${job_id}.fence`, `${job_id}.lock`, '.budget.lock']
        .every(name => existsSync(join(dataRoot, 'data/automation', name))));
      debits.push(readBudget(options).calls.at(-1));
      const input = request(prompt);
      if (step === 'revise') return reply(edit(input, claim(reviews.length + 2)));
      reviews.push(input.paragraphs);
      return reply(reviews.length < 3 ? revise(input) : clear(input));
    },
  });
  assert.equal(result.approved, true, result.reason);
  assert.ok(result.requiresPublish);
  assert.equal(reads, 5);
  assert.deepEqual(comparisons, [published, undefined, undefined]);
  assert.deepEqual(reviews, [1, 3, 4].map(n => [claim(n).text, claim(2).text]));
  assert.deepEqual(locks, Array(5).fill(true));
  assert.deepEqual(debits.map(c => c.step), ['review', 'revise', 'review', 'revise', 'review']);
  assert.ok(debits.every(c => c.job_id === job_id && c.status === 'running'
    && (c.parent_attempt_id ?? c.attempt_id) === handle.state.attempt_id));
  assert.equal(new Set(debits.map(c => c.attempt_id)).size, 5);
  assert.equal(readBudget(options).tokens, 160);
  assert.equal(readFileSync(published, 'utf8'), bytes);
  await assert.rejects(handle.dispatch(options.budget, () => true), /already dispatched/);
  assert.equal((await runCvReview(options, { render })).reason, 'wrong_claim');
  assert.equal(readBudget(options).used, 5);
  const next = await handle.commit(() => writeFileSync(published, readFileSync(result.path)), result);
  assert.equal(next.next, 'read_form', next.error);
  assert.notEqual(next.verified.cv.pdf_sha256, digest(bytes));
  assert.equal(next.verified.review.pdf_sha256, digest(readFileSync(published)));
  const { started_at, finished_at } = next.attempts.at(-1);
  assert.deepEqual(readOverview(options).jobs[0].metrics, [{
    step: 'review', calls: 5, unpriced: 0, cost_usd: 0.05, ms: Date.parse(finished_at) - Date.parse(started_at),
  }]);
});

test('a claimed revision cannot borrow review-only permission or requeue a paid parent', async t => {
  const { options, take } = await reviewJob(t);
  options.handle = await take();
  options.budget = { source: 'scheduled', schedule_id: 'night', round_id: 'one', billing: 'metered' };
  await configureBudget({ ...options, daily_cap: 8 });
  await authorizeSchedule({ ...options, schedule_id: 'night', accept_costs: true, steps: ['review'], round_cap: 1 });
  const result = await runCvReview(options, { render, run: ({ prompt }) => reply(revise(request(prompt))) });
  assert.equal(result.reason, 'step_not_allowed');
  assert.equal(readBudget(options).used, 1);
  assert.equal((await take()).reason, 'needs_check');
  assert.equal(readJob(options).model_pending, 'review');
});

test('clearance of a private revision is never approval of the old indexed PDF', async t => {
  const { options, take, bytes, published } = await reviewJob(t);
  options.handle = await take();
  const result = await runCvReview(options, { render, run({ step, prompt }) {
    const input = request(prompt);
    if (step === 'revise') return reply(edit(input, claim(3)));
    return reply(input.paragraphs[0] === lines[0] ? revise(input) : clear(input));
  } });
  assert.equal(result.approved, true, result.reason);
  const next = await options.handle.commit(() => {}, result);
  assert.equal(next.status, 'needs_check');
  assert.equal(next.verified.review, undefined);
  assert.equal(readFileSync(published, 'utf8'), bytes);
});

for (const outcome of ['lost', 'cancelled', 'aborted']) {
  test(`claimed revision ${outcome}: stop the chain and release its slot`, async t => {
    const { options, take } = await reviewJob(t);
    const handle = options.handle = await take();
    const controller = new AbortController();
    options.signal = controller.signal;
    const result = await runCvReview(options, { render, async run({ prompt, step }) {
      const input = request(prompt);
      if (step === 'review') return reply(revise(input));
      if (outcome === 'lost') throw new Error('child lost');
      if (outcome === 'cancelled') await handle.cancel();
      else controller.abort();
      return reply(edit(input, claim(3)));
    } });
    assert.equal(result.approved, false);
    const cancel = outcome !== 'lost';
    const budget = readBudget(options);
    assert.equal(budget.active, 0);
    assert.deepEqual(budget.calls.map(c => c.status), ['done', cancel ? 'cancelled' : 'unknown']);
    const [metric] = readOverview(options).jobs[0].metrics;
    assert.deepEqual([metric.calls, metric.cost_usd, metric.unpriced], cancel ? [2, 0.02, 0] : [2, 0.01, 1]);
    assert.equal((await take()).reason, cancel ? 'cancelled' : 'needs_check');
    if (!cancel) assert.equal(readJob(options).error, 'outcome_unknown');
    await assert.rejects(handle.commit(() => {}), /Stale/);
  });
}

test('only a T09 override can admit a low-fit manual review, never a scheduled review or a copied handle', async t => {
  const { options, take } = await reviewJob(t, 3.99);
  assert.equal((await take()).reason, 'low_fit');
  const { job_id, revision, version } = readOverview(options).jobs[0];
  await overviewAction(options, { job_id, revision, version, action: 'override', reason: 'Direct referral from the test team' });
  assert.equal((await take('scheduled')).reason, 'low_fit');
  const handle = options.handle = await take();
  assert.equal(handle.claimed, true, handle.reason);
  const services = { render, run: ({ prompt }) => reply(clear(request(prompt))) };
  const scheduled = { source: 'scheduled', schedule_id: 'night', round_id: 'one', billing: 'metered' };
  await configureBudget({ ...options, daily_cap: 8 });
  await authorizeSchedule({ ...options, schedule_id: 'night', accept_costs: true, steps: ['review', 'revise'], round_cap: 1 });
  assert.equal((await runCvReview({ ...options, budget: scheduled }, services)).approved, false);
  assert.equal((await runCvReview({ ...options, handle: { ...handle } }, services)).approved, false);
  await assert.rejects(handle.dispatch(scheduled, () => true), /not authorized/);
  await assert.rejects(reserveCall({ ...options.budget, dataRoot: options.dataRoot, job_id,
    step: 'revise', attempt_id: `${handle.state.attempt_id}-1` }, () => true), /claim required/);
  assert.equal(readBudget(options).used, 0);
  const result = await runCvReview(options, services);
  assert.equal(result.approved, true, result.reason);
  assert.equal(readBudget(options).used, 1);
  assert.ok((await handle.commit(() => {}, result)).verified.review.approved);
});

const installed = existsSync(chromium.executablePath()) && spawnSync('pdftotext', ['-v']).status === 0;
test('actual strict PDF gate catches drift, clipped content and excess pages before any reviewer', {
  skip: !installed && !toolRequired('browser') && 'Needs Chromium and Poppler',
}, async t => {
  const args = fixture(t);
  const clean = await runCvReview(args, { run: ({ prompt }) => reply(clear(request(prompt))) });
  assert.equal(clean.approved, true, clean.reason);
  const sources = reviewSources(args.dataRoot);
  for (const html of [
    '<p>Led a team of 400 engineers.</p>',
    `<p style="height:1px;overflow:hidden">${lines[0]}</p>`,
    `<p>${lines[0]}</p><p style="break-before:page">&#160;</p><p style="break-before:page">${lines[1]}</p>`,
    `<p>${lines[0]}</p><p style="break-before:page">${lines[1]}</p>`,
  ]) {
    await assert.rejects(renderForReview({ directory: reviewDirectory(args.dataRoot), sources, maxPages: html.includes('&#160;') ? 3 : 1,
      html: `<html><body>${html}</body></html>` }));
  }
  const bad = await runCvReview({ ...args, claims: Array(90).fill(claim(1)), maxPages: 1 },
    { run: () => { throw new Error('Unexpected call'); } });
  assert.equal(bad.reason, 'mechanical_check_failed');
  assert.equal(readBudget(args).used, 1);
});
