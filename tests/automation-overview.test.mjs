import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const hasWeb = existsSync(new URL('../web/src/', import.meta.url));
const test = hasWeb ? nodeTest : nodeTest.skip;
const { createJob, digest, inputDigests, postingFingerprint, readJob, updateJob } =
  hasWeb ? await import('../lib/automation/state.mjs') : {};
const { hasLowFitOverride, overviewAction, readOverview, recordSelection } =
  hasWeb ? await import('../lib/automation/overview.mjs') : {};

delete process.env.CAREER_OPS_TRACKER;
const jd = 'Work on deterministic tests for an offline fixture at this fictional local organization.';
const inputs = hasWeb && inputDigests({
  resume: 'secret-resume', profile: '', experience: '', contact: '', evidence: '', template: '',
  jd, answers: 'secret-answer', questions: 'secret-question',
});
const url = 'https://example.invalid/jobs/test';
const fingerprint = hasWeb && postingFingerprint(url, inputs.jd);
const reason = 'The team offers a part-time apprenticeship in my target field.';

function fixture(t) {
  const dataRoot = resolve(`.automation-overview-${randomUUID()}`);
  mkdirSync(dataRoot);
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));
  const key = { dataRoot, job_id: 'job' };
  const dir = join(dataRoot, 'data/automation');
  const overview = () => readOverview(key);
  const row = () => overview().jobs.find(j => j.job_id === key.job_id);
  const read = () => readJob(key);
  const create = (extra = {}) => createJob({ ...key, report_num: 17, fingerprint, inputs, ...extra });
  const run = (action, extra = {}) => {
    const { revision, attempt_id } = read();
    return updateJob({ ...key, action, revision, attempt_id, inputs, executor: 'worker', ...extra });
  };
  const send = (action, extra = {}) => {
    const { job_id, revision, version } = row();
    return overviewAction(key, { action, job_id, revision, version, ...extra });
  };
  const report = (score, text = jd, num = '017') => {
    mkdirSync(join(dataRoot, 'reports'), { recursive: true });
    const file = `reports/${num}-fictional-2026-12-17.md`;
    const body = `# Evaluation: Fictional — Tester\n**URL:** ${url}\n**Score:** ${score}/5\n\n## Job Description (archived verbatim)\n\n${text}\n`;
    writeFileSync(join(dataRoot, file), body);
    writeFileSync(join(dataRoot, 'data/applications.md'), [
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
      '|---|---|---|---|---|---|---|---|---|---|',
      `| 99 | 2026-12-17 | Fictional | Tester | ${score}/5 | Evaluated | ❌ | [${num}](../${file}) | | ${url} |`,
    ].join('\n'));
  };
  return { key, dir, overview, row, read, create, run, send, report };
}

test('two views share the current revision; no recovery, start, input bypass or arbitrary mutation', async t => {
  const { key, row, create, read, run, send } = fixture(t);
  assert.deepEqual(readOverview(key), { jobs: [], reminders: [] });
  await create();
  const first = row();
  for (const action of ['recover', 'start', 'invalidate', 'complete', 'resume', 'override']) {
    await assert.rejects(send(action));
  }
  await assert.rejects(send('pause', { status: 'ready' }));
  await send('pause');
  assert.equal(row().status, 'paused');
  await assert.rejects(send('cancel', { revision: first.revision }), /review-again/);
  await send('resume');
  await run('needs_input');
  await assert.rejects(send('resume'), /review-again/);
  assert.equal(read().status, 'needs_input');
  await send('cancel');
  assert.equal(read().status, 'cancelled');
  assert.deepEqual(row().actions, []);
});

test('only the latest bounded selection is visible; receipt fields cannot leak through the overview', async t => {
  const { create, key, overview, dir } = fixture(t);
  await create();
  const write = selection => recordSelection({ ...key, offers: [], limit: 1, constraint: 'round_limit', selection });
  const selected = [{ title: 'Engineer', company: 'Fixture', match: { score: 81, basis: 'skills' } }];
  const deferred = Array.from({ length: 500 }, (_, i) => ({ ...selected[0], company: `Company ${i}` }));
  write({ selected, deferred, blocked: [] });
  assert.equal(overview().selection.totals.deferred, 500);
  assert.equal(overview().selection.deferred.length, 100);
  write({ selected: [], deferred: [], blocked: [{ url, reason: 'secret-reason' }] });
  const path = join(dir, '.selection.json');
  const body = readFileSync(path, 'utf8');
  assert.doesNotMatch(body, /secret-|Fixture|Company|https:/);
  const record = JSON.parse(body);
  Object.assign(record.blocked[0], { detail: 'secret-answer', reason: 'secret-error', title: 'https://secret-host' });
  writeFileSync(path, JSON.stringify({ ...record, private: 'secret-resume' }));
  const result = overview();
  assert.equal(result.jobs.length, 1);
  assert.deepEqual(result.selection.blocked, [{ title: '', company: '', reason: 'unconfirmed' }]);
  assert.doesNotMatch(JSON.stringify(result), /secret-/);
});

test('running cancellation requires a fenced T02 owner, never a bare status change', async t => {
  const { key, overview, create, run, send } = fixture(t);
  await create();
  await run('start');
  await assert.rejects(send('cancel'), /review-again/);
  await assert.rejects(send('pause'), /review-again/);
  const { dataRoot } = key;
  const batch = join(dataRoot, 'batch');
  mkdirSync(batch);
  const env = {
    CAREER_OPS_ROOT: dataRoot, CAREER_OPS_BATCH_STATE: join(batch, 'batch-state.tsv'),
    CAREER_OPS_TRACKER_DB: join(dataRoot, 'data/applications.db'), CAREER_OPS_FOLLOWUPS: '',
    CAREER_OPS_ADDITIONS: join(batch, 'tracker-additions'), CAREER_OPS_PDF_INDEX: join(dataRoot, 'data/pdf-index.tsv'),
  };
  for (const [name, value] of Object.entries(env)) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  const { claimWork } = await import('../lib/automation/claims.mjs');
  const claim = await claimWork({ dataRoot, inputs, fingerprint: postingFingerprint(`${url}/2`, inputs.jd) });
  assert.ok(claim.claimed);
  const { job_id, revision, version } = overview().jobs.find(j => j.job_id === claim.state.job_id);
  await overviewAction(key, { job_id, revision, version, action: 'cancel' });
  assert.equal(readJob({ dataRoot, job_id }).status, 'cancelled');
  const [step] = overview().jobs.find(j => j.job_id === job_id).metrics;
  assert.deepEqual([step.calls, step.unpriced], [0, 0]);
  await assert.rejects(claim.commit(() => assert.fail('stale commit')), /Stale/);
  assert.deepEqual(readdirSync(join(dataRoot, 'reports')), []);
});

test('100 identical errors give one reminder until resolved, and new inputs change its identity', async t => {
  const { overview, row, create, run, read, report, dir } = fixture(t);
  await create();
  await run('start');
  assert.equal(row().metrics[0].unpriced, 1);
  assert.equal(row().metrics[0].cost_usd, null);
  await run('fail', { error: 'outcome_unknown', usage: { cost_usd: 0.17, tokens: 50 } });
  const first = overview().reminders[0];
  for (let i = 1; i < 100; i++) await run('recover');
  assert.deepEqual(overview().reminders, [first]);
  const { ms, calls, cost_usd, unpriced } = row().metrics[0];
  assert.ok(ms >= 0);
  assert.deepEqual([calls, cost_usd, unpriced], [1, 0.17, 0]);
  assert.doesNotMatch(JSON.stringify(overview()), /secret-|worker|inputs|answers|attempt_id/);
  // An event stream must never be a second source of reminders.
  writeFileSync(join(dir, 'job.events.jsonl'), 'malformed event');
  assert.deepEqual(overview().reminders, [first]);
  report(4);
  await run('recover');
  assert.equal(read().step, 'cv');
  assert.deepEqual(overview().reminders, []);
  assert.deepEqual([row().has_report, row().report_num], [true, 17]);
  await assert.rejects(run('start', { inputs: { ...inputs, jd: digest('other') } }));
  const fresh = { ...inputs, jd: digest('other') };
  await run('invalidate', { inputs: fresh, report_num: 18, fingerprint: postingFingerprint(url, fresh.jd) });
  await run('start', { inputs: fresh });
  await run('fail', { error: 'outcome_unknown' });
  const second = overview().reminders;
  assert.equal(second.length, 1);
  assert.equal(second[0].reason, first.reason);
  assert.notEqual(second[0].id, first.id);
  assert.deepEqual([row().metrics[0].cost_usd, row().metrics[0].unpriced], [0.17, 1]);
});

test('report navigation follows the verified report at click time, never a reused tracker number', {
  skip: !process.features?.typescript,
}, async t => {
  const { key, row, create, read, run, report } = fixture(t);
  const { dataRoot } = key;
  for (const [name, value] of Object.entries({ CAREER_OPS_CODE_ROOT: resolve('.'), CAREER_OPS_ROOT: dataRoot })) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  await import('../web/tests/helpers/web-ts-alias-loader.mjs');
  const { GET } = await import('../web/src/app/api/automation/overview/route.ts');
  await create();
  assert.equal(row().has_report, false);
  report(4);
  await run('recover');
  const snapshot = read();
  const { job_id, version } = row();
  const link = `http://localhost/api/automation/overview?job_id=${job_id}&version=${version}`;
  const open = () => GET(new Request(link));
  const original = await open();
  assert.equal(original.headers.get('location'), '/pipeline/99');
  assert.equal(original.headers.get('cache-control'), 'no-store');
  const tracker = join(dataRoot, 'data/applications.md');
  const [header, rule, entry] = readFileSync(tracker, 'utf8').split('\n');
  const other = entry.replace('Fictional', 'Other').replaceAll('017', '045').replace(url, `${url}/other`);
  const replace = (...entries) => writeFileSync(tracker, [header, rule, ...entries].join('\n'));
  replace(other, entry.replace('| 99 |', '| 12 |'));
  assert.equal((await open()).headers.get('location'), '/pipeline/12');
  for (const rows of [[other], [other, entry], [entry, entry.replace('| 99 |', '| 12 |')],
    [entry.replace('fictional-', 'wrong-')]]) {
    replace(...rows);
    assert.equal((await open()).status, 409);
  }
  report(4);
  assert.equal((await GET(new Request(link.replace(version, digest('other'))))).status, 409);
  report(4.5);
  assert.equal((await open()).status, 409);
  assert.deepEqual(read(), snapshot);
});

test('a low-fit decision is specific, immutable, private and bound to this job, JD and evaluation', async t => {
  const { key, row, create, read, run, send, report, dir, overview } = fixture(t);
  await create();
  report(3.99);
  await run('recover');
  await run('pause');
  const state = read();
  const original = row();
  assert.equal(overview().reminders[0].reason, 'low_fit');
  assert.equal(original.score, 3.99);
  for (const invalid of ['', '   ', 'yes', '繼續', '!!!!!!', 'a'.repeat(501)]) {
    await assert.rejects(send('override', { reason: invalid }), /specific-reason/);
  }
  await assert.rejects(send('resume'), /review-again/);
  await assert.rejects(send('override', { reason, version: digest('other') }), /review-again/);
  await assert.rejects(send('override', { reason, score: 5 }));
  const competing = await Promise.allSettled([send('override', { reason }), send('override', { reason })]);
  assert.equal(competing.filter(c => c.status === 'fulfilled').length, 1);
  assert.deepEqual(read(), state);
  assert.deepEqual(overview().reminders, []);
  const manual = state => hasLowFitOverride({ ...key, state, source: 'manual' });
  assert.ok(manual(state));
  assert.equal(hasLowFitOverride({ ...key, state, source: 'scheduled' }), false);
  assert.equal(hasLowFitOverride({ ...key, state }), false);
  assert.ok(!JSON.stringify(overview()).includes(reason));
  const record = JSON.parse(readFileSync(join(dir, `.low-fit-${original.version}.json`), 'utf8'));
  assert.equal(record.reason, reason);
  assert.equal(record.at, row().approved_at);
  assert.equal(record.jd, inputs.jd);
  report(3.98);
  assert.equal(manual(state), false);
  await assert.rejects(send('resume'), /review-again/);
  report(3.99);
  await send('resume');
  const another = await create({ job_id: 'other' });
  const other = await updateJob({ ...key, job_id: another.job_id, action: 'recover', revision: another.revision, inputs });
  assert.equal(manual(other), false);
  const nextJd = jd + ' New description.';
  const fresh = { ...inputs, jd: digest(nextJd) };
  await run('invalidate', { inputs: fresh, fingerprint: postingFingerprint(url, fresh.jd), report_num: 18 });
  report(3.99, nextJd, '018');
  await run('recover', { inputs: fresh });
  assert.equal(manual(state), false);
  assert.equal(manual(read()), false);
  assert.equal(row().approved_at, null);
  await assert.rejects(send('override', { reason, version: original.version }), /review-again/);
  await send('override', { reason: '希望轉職到這個團隊專注的領域' });
});

test('only a fixed, synthetic T00b rehearsal can be started', async t => {
  const { key } = fixture(t);
  await assert.rejects(overviewAction(key, { action: 'rehearse', url }));
  assert.deepEqual(await overviewAction({}, { action: 'rehearse' }),
    { status: 'ok', calls: 1, reports: 1, merged: 1 });
  assert.deepEqual(readdirSync(key.dataRoot), []);
});

test('1,000 T01 snapshots, 30 consecutive serialized summaries: 29 within 500 ms', async t => {
  const { dir, create, overview } = fixture(t);
  const base = await create();
  // Seed on-disk snapshots without timing 1,000 lock acquisitions or fsyncs.
  for (let i = 1; i < 1000; i++) {
    const job_id = `synthetic-${i}`;
    const state = { ...base, job_id, report_num: i + 17, fingerprint: digest(job_id) };
    writeFileSync(join(dir, `${job_id}.json`), JSON.stringify({ ...state, checksum: digest(JSON.stringify(state)) }));
  }
  const timings = [];
  for (let i = 0; i < 30; i++) {
    const start = performance.now();
    const summary = overview();
    const body = JSON.stringify(summary);
    timings.push(performance.now() - start);
    assert.equal(summary.jobs.length, 1000);
    assert.doesNotMatch(body, /secret-|inputs|answers|expected|verified/);
  }
  const met = timings.filter(ms => ms < 500).length;
  const warm = timings.slice(1).sort((a, b) => a - b);
  t.diagnostic(`cold ${timings[0].toFixed(1)} ms; warm median ${warm[14].toFixed(1)} ms; max ${Math.max(...timings).toFixed(1)} ms; ${met}/30 < 500 ms`);
  assert.ok(met >= 29);
});
