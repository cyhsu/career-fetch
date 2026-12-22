import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const hasWeb = existsSync(new URL('../web/src/', import.meta.url));
const test = hasWeb ? nodeTest : nodeTest.skip;
const {
  authorizeSchedule, checkBudget, configureBudget, estimateCost, finishCall, MODEL_STEPS, readBudget,
  reserveCall, revokeSchedule,
} = hasWeb ? await import('../lib/automation/budget.mjs') : {};
const { createJob, inputDigests, listJobs, postingFingerprint, updateJob } =
  hasWeb ? await import('../lib/automation/state.mjs') : {};

const exec = promisify(execFile);
const noLaunch = () => assert.fail('unauthorized model launch');
const request = {
  source: 'scheduled', schedule_id: 'night', round_id: 'run-1',
  step: 'evaluate', job_id: 'example', billing: 'metered',
};
const grant = { schedule_id: 'night', steps: MODEL_STEPS, round_cap: 1, accept_costs: true };

function fixture(t) {
  const dataRoot = resolve(`.automation-budget-${randomUUID()}`);
  mkdirSync(dataRoot);
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));
  const root = { dataRoot };
  const read = () => readBudget(root);
  const start = (fields = {}, launch = () => true) =>
    reserveCall({ ...root, ...request, attempt_id: randomUUID(), ...fields }, launch);
  const deny = async (reason, fields) => assert.deepEqual(await start(fields, noLaunch), { ok: false, reason });
  const finish = ({ call_id }, fields = {}) => finishCall({ dataRoot, call_id, status: 'done', ...fields });
  const enable = async (daily_cap = 10, slots = 1) => {
    await configureBudget({ ...root, daily_cap, slots });
    await authorizeSchedule({ ...root, ...grant });
  };
  return { root, read, start, deny, finish, enable };
}

test('limits, explicit consent, allowed steps and stable schedule/run IDs are independent gates', async t => {
  const { root, read, deny, start, finish } = fixture(t);
  assert.equal(read().slots, 1);
  assert.equal(existsSync(join(root.dataRoot, 'data')), false);
  await deny('not_authorized');
  await assert.rejects(authorizeSchedule({ ...root, ...grant }), /daily cap/);
  await configureBudget({ ...root, daily_cap: 5 });
  for (const patch of [{ accept_costs: 1 }, { steps: [] }, { steps: ['submit'] }, { round_cap: 0 }]) {
    await assert.rejects(authorizeSchedule({ ...root, ...grant, ...patch }));
  }
  await deny('not_authorized');
  await authorizeSchedule({ ...root, ...grant, steps: ['evaluate', 'cv'] });
  await deny('not_authorized', { schedule_id: 'morning' });
  await deny('not_authorized', { round_id: null });
  await deny('not_authorized', { source: undefined });
  await deny('not_authorized', { source: 'manual' });
  await deny('step_not_allowed', { step: 'review' });
  const call = await start({}, call_id => {
    assert.equal(read().calls[0].call_id, call_id);
    assert.equal(read().active, 1);
    return 7;
  });
  assert.equal(call.result, 7);
  await finish(call);
  const queued = { step: 'cv' };
  assert.deepEqual(checkBudget({ ...root, ...request, ...queued }), { ok: true });
  await revokeSchedule({ ...root, schedule_id: 'night' });
  assert.equal(checkBudget({ ...root, ...request, ...queued }).reason, 'not_authorized');
  await deny('not_authorized', queued);
  assert.equal(read().used, 1);
  assert.equal(read().remaining, 4);
});

test('round caps count distinct evaluations, not retries; every stage consumes shared daily calls', async t => {
  const { enable, start, finish, deny, root, read } = fixture(t);
  await enable(6);
  await finish(await start(), { status: 'failed' });
  await deny('round_limit', { job_id: 'second' });
  await finish(await start({ attempt_id: 'retry' }));
  await deny('duplicate_attempt', { attempt_id: 'retry' });
  await deny('already_evaluated_or_pending', { round_id: 'run-2' });
  for (const step of ['cv', 'review', 'revise', 'answer']) {
    await finish(await start({ step }), { usage: { tokens: 100, cost_usd: 0.25 } });
  }
  await authorizeSchedule({ ...root, ...grant, schedule_id: 'morning' });
  await deny('daily_limit', { job_id: 'second', schedule_id: 'morning' });
  await deny('daily_limit', { source: 'manual', job_id: 'other', schedule_id: null, round_id: null });
  assert.equal(read().used, 6);
  assert.equal(read().cost_usd, null);
  assert.deepEqual(read().calls.slice(2).map(c => c.usage.tokens), [100, 100, 100, 100]);
});

test('subscription gates, persistent throttling, pause, cancellation and local day rollover', async t => {
  const { enable, start, finish, deny, root, read } = fixture(t);
  const clock = t.mock.method(Date, 'now', () => new Date(2026, 4, 5, 12).getTime());
  await enable(2);
  await deny('billing_unknown', { billing: undefined });
  await deny('plan_unknown', { billing: 'subscription', planUsage: null });
  await deny('plan_exhausted', { billing: 'subscription', planUsage: { rows: [{ percent: 1 }, { percent: 100 }] } });
  const first = await start({ billing: 'subscription', planUsage: { rows: [{ percent: 25 }] } });
  await configureBudget({ ...root, paused: true });
  await deny('paused');
  const retry_at = Date.now() + 20_000;
  await finish(first, { status: 'rate_limited', retry_at });
  assert.equal(read().active, 0);
  await configureBudget({ ...root, paused: false });
  await deny('rate_limited');
  clock.mock.mockImplementation(() => retry_at);
  await deny('cancelled', { signal: AbortSignal.abort() });
  const second = await start();
  const day = read().day;
  clock.mock.mockImplementation(() => retry_at + 86_400_000);
  assert.notEqual(read().day, day);
  assert.equal(read().used, 0);
  await deny('no_slot');
  await finish(second, { status: 'cancelled' });
  const third = await start();
  await finish(second);
  assert.equal(read().calls[1].status, 'cancelled');
  assert.equal(read().active, 1);
  await finish(third, { usage: { tokens: 44 } });
  assert.equal(read().tokens, 44);
  assert.equal(read().cost_usd, null);
  assert.deepEqual(estimateCost({ ...root, step: 'evaluate', count: 2 }),
    { tokens: 88, cost_usd: null, samples: 1 });
});

test('separate Web, Web, scheduler processes race for the last slot and the last daily call', async t => {
  const script = `
    import { reserveCall } from './lib/automation/budget.mjs';
    import { appendFileSync } from 'node:fs';
    const [input] = process.argv.slice(1);
    const request = JSON.parse(input);
    const result = await reserveCall(request, id => appendFileSync(request.dataRoot + '/launches', id + '\\n'));
    console.log(JSON.stringify(result));
  `;
  for (const [cap, slots, reason] of [[10, 1, 'no_slot'], [1, 3, 'daily_limit']]) {
    const { enable, root, read, finish } = fixture(t);
    await enable(cap, slots);
    const runs = await Promise.all(['tab-1', 'tab-2', 'scheduled'].map(async job_id => {
      const source = job_id === 'scheduled' ? request : { source: 'manual' };
      const fields = { ...root, ...source, job_id, attempt_id: randomUUID(), billing: 'metered', step: 'evaluate' };
      const { stdout } = await exec(process.execPath, ['--input-type=module', '-e', script, JSON.stringify(fields)]);
      return JSON.parse(stdout);
    }));
    const winner = runs.find(r => r.ok);
    assert.equal(runs.filter(r => r.reason === reason).length, 2);
    assert.equal(readFileSync(join(root.dataRoot, 'launches'), 'utf8'), `${winner.call_id}\n`);
    assert.equal(read().active, 1);
    await finish(winner, { status: 'unknown' });
    assert.equal(read().active, 0);
    assert.equal(read().used, 1);
  }
});

test('CLI opt-in and revoke propagate across processes, limits never clear consumed budget', async t => {
  const { root, start, finish, deny, read } = fixture(t);
  const run = (...args) => spawnSync(process.execPath, ['automation-budget.mjs', ...args], {
    env: { ...process.env, CAREER_OPS_ROOT: root.dataRoot }, encoding: 'utf8',
  });
  assert.equal(run('limits', '8').status, 0);
  assert.notEqual(run('enable', 'night', 'evaluate,cv', '3').status, 0);
  await deny('not_authorized');
  assert.equal(run('enable', 'night', 'evaluate,cv', '3', '--accept-costs').status, 0);
  await deny('not_authorized', { schedule_id: 'morning' });
  await finish(await start());
  assert.equal(run('disable', 'night').status, 0);
  await deny('not_authorized', { step: 'cv' });
  assert.equal(run('limits', '10', '2').status, 0);
  assert.deepEqual(JSON.parse(run('status', '--json').stdout), read());
  assert.equal(read().used, 1);
});

test('T01 completed evaluations are not dispatched again; estimate uses local verified attempts and calls', async t => {
  const { root, enable, start, deny, finish } = fixture(t);
  await enable();
  const jd = 'Test a synthetic accounting system for a fictional company.';
  const url = 'https://example.invalid/job';
  const inputs = inputDigests({
    resume: '', profile: '', experience: '', evidence: '', jd, contact: '', template: '', questions: '', answers: '',
  });
  const key = { ...root, job_id: 'example' };
  const report = 'reports/017-demo-2026-12-17.md';
  const job = await createJob({
    ...key, inputs, fingerprint: postingFingerprint(url, inputs.jd), report_num: 17, expected: { report },
  });
  const running = await updateJob({ ...key, revision: job.revision, action: 'start', inputs, executor: 'worker' });
  mkdirSync(join(root.dataRoot, 'reports'));
  writeFileSync(join(root.dataRoot, report),
    `# Evaluation: Demo — Tester\n**URL:** ${url}\n**Score:** 4.49/5\n**Legitimacy:** High Confidence\n\n## Job Description (archived verbatim)\n\n${jd}\n`);
  await updateJob({
    ...key, revision: running.revision, action: 'complete', inputs, attempt_id: running.attempt_id,
    usage: { tokens: 50, cost_usd: 0.1 },
  });
  await deny('already_evaluated_or_pending');
  await finish(await start({ job_id: 'other' }), { usage: { tokens: 150, cost_usd: 0.3 } });
  assert.equal(listJobs(root).length, 1);
  assert.deepEqual(estimateCost({ ...root, step: 'evaluate', count: 3 }),
    { tokens: 300, cost_usd: 0.6, samples: 2 });
  assert.deepEqual(estimateCost({ ...root, step: 'evaluate', evaluationSections: ['summary'] }),
    { tokens: null, cost_usd: null, samples: 0 });
});

test('crashes and damaged budgets fail closed; root and ledger cannot be redirected', async t => {
  const { root, enable, start, deny, read } = fixture(t);
  await enable();
  await assert.rejects(start({}, () => { throw new Error('dispatch failed'); }), /dispatch failed/);
  assert.equal(read().used, 1);
  await deny('already_evaluated_or_pending');
  const file = join(root.dataRoot, 'data', 'automation', '.budget.json');
  const before = readFileSync(file, 'utf8');
  writeFileSync(file, before.replace('"daily_cap":10', '"daily_cap":99'));
  await assert.rejects(start({}, noLaunch), /Corrupt/);
  const other = fixture(t);
  assert.equal(other.read().used, 0);
  if (process.platform !== 'win32') {
    symlinkSync(join(root.dataRoot, 'data'), join(other.root.dataRoot, 'data'));
    await assert.rejects(other.enable(), /Unsafe/);
    rmSync(file);
    symlinkSync(join(other.root.dataRoot, 'unrelated'), file);
    await assert.rejects(enable(), /Unsafe/);
  }
});
