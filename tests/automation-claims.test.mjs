import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { acquireDirLock } from '../lib/dir-lock.mjs';
import { gcStaleReportReservations, reserveReportNumbers } from '../reserve-report-num.mjs';

import { cancelWork, claimWork } from '../lib/automation/claims.mjs';
import {
  dispatchAttempt, inputDigests, listJobs, postingFingerprint, readEvents, readJob,
} from '../lib/automation/state.mjs';

const hasWeb = existsSync(new URL('../web/src/', import.meta.url));
const webTest = hasWeb ? test : test.skip;
const { configureBudget, finishCall, readBudget, reserveCall } = hasWeb ? await import('../lib/automation/budget.mjs') : {};
const { persistEvaluation } = hasWeb ? await import('../web/src/lib/report-persist.mjs') : {};

const modulePath = resolve('lib/automation/claims.mjs');
const manual = { source: 'manual', billing: 'metered' };
const noLaunch = () => assert.fail('unexpected dispatch');
const jd = 'Test synthetic data fixtures and verify deterministic results with the example team.';
const inputs = inputDigests({
  jd, resume: 'demo', profile: '', experience: '', evidence: '', contact: '',
  template: '', answers: '', questions: '',
});

function fixture(t) {
  const dataRoot = resolve(`.claims-${randomUUID()}`);
  const dir = join(dataRoot, 'data/automation');
  const batch = join(dataRoot, 'batch');
  mkdirSync(dir, { recursive: true });
  mkdirSync(batch);
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));
  const stateFile = join(batch, 'batch-state.tsv');
  const env = {
    TMPDIR: dataRoot, TEMP: dataRoot, TMP: dataRoot, CAREER_OPS_BATCH_STATE: stateFile,
    CAREER_OPS_TRACKER: '', CAREER_OPS_TRACKER_LOCK: '', CAREER_OPS_FOLLOWUPS: '',
    CAREER_OPS_TRACKER_DB: join(dataRoot, 'data/applications.db'),
    CAREER_OPS_ADDITIONS: join(batch, 'tracker-additions'), CAREER_OPS_PDF_INDEX: join(dataRoot, 'data/pdf-index.tsv'),
  };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const url = 'https://jobs.example.invalid/1';
  const request = { dataRoot, fingerprint: postingFingerprint(url, inputs.jd), inputs };
  const reports = () => readdirSync(join(dataRoot, 'reports'));
  const lease = claim => join(dir, `${claim.state.job_id}.lease`);
  const publish = ({ reservedNum }) => writeFileSync(join(dataRoot, 'reports',
    `${reservedNum}-demo-2026-12-17.md`), report(url, jd), { flag: 'wx' });
  return { dir, batch, stateFile, url, request, dataRoot, publish, reports, lease };
}

function report(url, jd) {
  return `# Evaluation: Demo — Tester\n**URL:** ${url}\n**Score:** 4.1/5\n**Legitimacy:** High Confidence\n\n## Job Description (archived verbatim)\n\n${jd}\n`;
}

test('two independent entrants: 100 inputs, 30 duplicates, 70 claims, reservations and verified reports', async t => {
  const { request, dataRoot, reports } = fixture(t);
  const script = `
    import { once } from 'node:events';
    import { writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { claimWork } from './lib/automation/claims.mjs';
    import { postingFingerprint } from './lib/automation/state.mjs';
    const report = ${report};
    process.send('ready');
    const [{ dataRoot, inputs, jd, offset }] = await once(process, 'message');
    process.disconnect();
    for (let i = 0; i < 50; ++i) {
      const url = 'https://jobs.example.invalid/' + (i < 30 ? i : i + offset);
      const fingerprint = postingFingerprint(url, inputs.jd);
      const result = await claimWork({ dataRoot, inputs, fingerprint, executor: offset ? 'manual' : 'scheduled' });
      if (!result.claimed) {
        if (!['busy', 'duplicate'].includes(result.reason)) throw new Error(result.reason);
        continue;
      }
      const state = await result.commit(({ reservedNum }) => {
        writeFileSync(join(dataRoot, 'reports', reservedNum + '-demo-2026-12-17.md'),
          report(url, jd), { flag: 'wx' });
      });
      if (!state.verified.evaluate) throw new Error('Unverified report');
    }`;
  const workers = [0, 20].map(offset => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'], timeout: 60_000,
      env: { ...process.env, CAREER_OPS_ROOT: dataRoot },
    });
    const done = once(child, 'exit');
    const ready = Promise.race([
      once(child, 'message'), done.then(() => { throw new Error('Worker exited before rendezvous'); }),
    ]);
    return { child, ready, done, offset };
  });
  await Promise.all(workers.map(worker => worker.ready));
  for (const { child, offset } of workers) child.send({ ...request, jd, offset });
  const exits = await Promise.all(workers.map(worker => worker.done));
  assert.deepEqual(exits, [[0, null], [0, null]]);
  const jobs = listJobs(request);
  assert.equal(jobs.length, 70);
  assert.equal(new Set(jobs.map(job => job.fingerprint)).size, 70);
  assert.equal(new Set(jobs.map(job => job.report_num)).size, 70);
  assert.equal(reports().length, 70);
  assert.ok(jobs.every(job => job.step === 'track' && job.verified.evaluate && job.attempts.length === 1));
  assert.equal((await claimWork(request)).reason, 'duplicate');
});

test('crash at the first durable reservation binding resumes the original slot', async t => {
  const { request, dataRoot, reports, publish } = fixture(t);
  const script = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      rename(from, to);
      if (to.endsWith('.lease')) process.kill(process.pid, 'SIGKILL');
    };
    syncBuiltinESMExports();
    const { claimWork } = await import('./lib/automation/claims.mjs');
    const [input] = process.argv.slice(1);
    await claimWork(JSON.parse(input));`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, JSON.stringify(request)],
    { encoding: 'utf8', env: { ...process.env, CAREER_OPS_ROOT: dataRoot } });
  assert.equal(child.signal, 'SIGKILL', child.stderr);
  assert.equal(listJobs(request).length, 0);
  const before = reports();
  const claim = await claimWork(request);
  assert.deepEqual(before, [`${claim.reservedNum}-RESERVED.md`]);
  utimesSync(join(dataRoot, 'reports', before[0]), 1, 1);
  assert.equal(await gcStaleReportReservations({ rootDir: dataRoot }), 0);
  assert.ok((await claim.commit(publish)).verified.evaluate);
  assert.equal(reports().length, 1);
});

webTest('duplicate cancellation from another client is idempotent and fences the writer', async t => {
  const { request, dataRoot, reports } = fixture(t);
  const claim = await claimWork(request);
  const command = { ...claim.state, dataRoot };
  const [a, b] = await Promise.all([cancelWork(command), claim.cancel()]);
  assert.deepEqual(a, b);
  assert.equal(a.status, 'cancelled');
  assert.equal(readEvents(command).filter(event => event.reason === 'cancel').length, 1);
  assert.deepEqual(reports(), []);
  await assert.rejects(claim.dispatch(manual, noLaunch), /Stale/);
  assert.equal(readBudget(request).used, 0);
  await assert.rejects(claim.commit(() => assert.fail('stale write')), /Stale/);
  assert.equal((await claimWork(request)).reason, 'cancelled');
});

webTest('a denied slot requeues without a model call, retaining the allocation for a fresh attempt', async t => {
  const { request, dataRoot, dir, publish, reports } = fixture(t);
  const busy = await reserveCall({
    ...manual, dataRoot, step: 'evaluate', job_id: 'busy', attempt_id: 'one',
  }, () => true);
  const first = await claimWork(request);
  const key = { dataRoot, job_id: first.state.job_id };
  const before = reports();
  assert.deepEqual(await first.dispatch(manual, noLaunch), { ok: false, reason: 'no_slot' });
  const queued = readJob(key);
  assert.equal(queued.status, 'queued');
  assert.equal(queued.model_pending, null);
  assert.equal(queued.error, null);
  assert.equal(queued.attempts[0].model, false);
  assert.ok(queued.attempts[0].finished_at);
  assert.equal(readEvents(key).at(-1).reason, 'budget_denied');
  assert.deepEqual(reports(), before);
  assert.equal(readBudget(request).used, 1);
  await finishCall({ dataRoot, call_id: busy.call_id, status: 'done' });

  const retry = await claimWork(request);
  assert.equal(retry.reservedNum, first.reservedNum);
  assert.notEqual(retry.state.attempt_id, first.state.attempt_id);
  await assert.rejects(first.dispatch(manual, noLaunch), /Stale/);
  await assert.rejects(reserveCall({ ...manual, ...first.state, dataRoot }, noLaunch), /claim required/);
  const child = Promise.withResolvers();
  const call = await retry.dispatch({ ...manual, ...first.state, step: 'cv' }, id => {
    for (const lock of [`${key.job_id}.fence`, `${key.job_id}.lock`, '.budget.lock']) {
      assert.ok(existsSync(join(dir, lock)));
    }
    const debit = readBudget(request).calls.at(-1);
    assert.equal(debit.call_id, id);
    assert.equal(debit.attempt_id, retry.state.attempt_id);
    assert.equal(debit.step, 'evaluate');
    return child.promise;
  });
  assert.equal(call.result, child.promise);
  await retry.heartbeat();
  await configureBudget({ dataRoot, paused: true });
  await assert.rejects(retry.dispatch(manual, noLaunch), /already dispatched/);
  await assert.rejects(dispatchAttempt({ ...retry.state, dataRoot }, manual, noLaunch), /claim required/);
  assert.equal(readJob(key).status, 'running');
  child.resolve();
  await finishCall({ dataRoot, call_id: call.call_id, status: 'done' });
  assert.ok((await retry.commit(publish)).verified.evaluate);
  assert.equal(readBudget(request).used, 2);
  assert.equal(reports().length, 1);
});

for (const denied of [true, false]) {
  const outcome = denied ? 'rebind a confirmed denial' : 'hold an unknown outcome';
  webTest(`overnight GC: ${outcome} without releasing a recycled slot`, async t => {
    const { request, dataRoot, publish, reports } = fixture(t);
    await configureBudget({ dataRoot, paused: denied });
    const script = `
      import { claimWork } from './lib/automation/claims.mjs';
      const [input] = process.argv.slice(1);
      const claim = await claimWork(JSON.parse(input));
      const result = await claim.dispatch(${JSON.stringify(manual)}, () => true);
      if (result.ok !== ${!denied}) throw new Error('unexpected admission');`;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, JSON.stringify(request)],
      { encoding: 'utf8', env: { ...process.env, CAREER_OPS_ROOT: dataRoot } });
    assert.equal(child.status, 0, child.stderr);
    const [before] = listJobs(request);
    const sentinel = join(dataRoot, 'reports', reports()[0]);
    utimesSync(sentinel, 1, 1);
    const options = { rootDir: dataRoot, trackerPath: join(dataRoot, 'data/applications.md') };
    assert.equal(await gcStaleReportReservations(options), 1);
    const [occupied] = await reserveReportNumbers(1, options);
    assert.equal(occupied, before.report_num);
    const foreign = readFileSync(sentinel, 'utf8');
    await configureBudget({ dataRoot, paused: false });
    const retry = await claimWork(request);
    assert.equal(retry.state.job_id, before.job_id);
    assert.equal(retry.claimed, denied);
    if (denied) {
      assert.notEqual(retry.state.report_num, occupied);
      assert.deepEqual(retry.state.attempts[0], before.attempts[0]);
      assert.ok((await retry.commit(publish)).verified.evaluate);
      assert.equal((await claimWork(request)).reason, 'duplicate');
      assert.equal(reports().length, 2);
    } else {
      assert.equal(retry.state.error, 'outcome_unknown');
      assert.equal((await claimWork(request)).reason, 'needs_check');
      assert.equal(reports().length, 1);
    }
    assert.equal(readFileSync(sentinel, 'utf8'), foreign);
  });
}

webTest('a lease expiring while waiting for admission cannot debit or launch', async t => {
  const { request, dir, lease } = fixture(t);
  const claim = await claimWork(request);
  const lock = await acquireDirLock(join(dir, '.budget.lock'), { timeoutMs: 500, retryMs: 5, staleMs: 1000 });
  const dispatch = claim.dispatch(manual, noLaunch);
  try {
    const deadline = Date.now() + 3000;
    while (!existsSync(join(dir, `${claim.state.job_id}.lock`))) {
      assert.ok(Date.now() < deadline, 'dispatch did not enter the fence');
      await sleep(5);
    }
    const path = lease(claim);
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), expires: Date.now() - 1 }));
  } finally { lock.release(); }
  await assert.rejects(dispatch, /Expired/);
  assert.equal(readBudget(request).used, 0);
  await claim.cancel();
});

webTest('expiry during the durable debit withdraws only the unlaunched reservation', async t => {
  const { request, dir } = fixture(t);
  const claim = await claimWork(request);
  const ledger = join(dir, '.budget.json');
  const now = Date.now();
  t.mock.method(Date, 'now', () => existsSync(ledger) ? now + 120_000 : now);
  await assert.rejects(claim.dispatch(manual, noLaunch), /Expired/);
  assert.deepEqual(readBudget(request).calls, []);
  await claim.cancel();
});

webTest('a synchronous launch error leaves a paid, uncertain attempt, never a budget rollback', async t => {
  const { request, dataRoot } = fixture(t);
  const claim = await claimWork(request);
  await assert.rejects(claim.dispatch(manual, () => { throw new Error('after launch'); }), /after launch/);
  await assert.rejects(claim.dispatch(manual, noLaunch), /already dispatched/);
  assert.equal(readBudget(request).calls[0].status, 'unknown');
  assert.equal(readJob({ dataRoot, job_id: claim.state.job_id }).model_pending, 'evaluate');
  assert.equal((await claim.fail('outcome_unknown')).status, 'needs_check');
  assert.equal((await claimWork(request)).reason, 'needs_check');
});

test('a commit in progress cannot be cancelled halfway through publishing', async t => {
  const { request, publish } = fixture(t);
  const claim = await claimWork(request);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const commit = claim.commit(async args => {
    started.resolve();
    await release.promise;
    publish(args);
  });
  await started.promise;
  const cancel = claim.cancel();
  release.resolve();
  assert.equal((await commit).step, 'track');
  await assert.rejects(cancel, /Stale/);
});

webTest('shared report writer borrows the reservation; a concurrent delete preserves merged and unrelated rows', async t => {
  const { request, dataRoot, reports, url } = fixture(t);
  const file = join(dataRoot, 'data/applications.md');
  writeFileSync(file, [
    '# Applications Tracker', '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
    '|---|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-12-16 | Keep | Writer | 4.2/5 | Evaluated | ❌ | - | unrelated | |',
    '| 2 | 2026-12-16 | Remove | Analyst | 4.3/5 | Evaluated | ❌ | - | delete | |', '',
  ].join('\n'));
  const claim = await claimWork(request);
  const markdown = report(url, jd).replace('## Job Description',
    '## Machine Summary\n```yaml\ncompany: Demo\nrole: Tester\nscore: 4.1\n```\n\n## Job Description');
  let deletion;
  const spawnFn = (exe, args, opts) => {
    if (!args[0].endsWith('merge-tracker.mjs')) {
      assert.ok(args[0].endsWith('persist-evaluation-report.mjs'), 'no second allocator');
      return spawn(exe, args, opts);
    }
    const merger = spawn(exe, args, {
      ...opts, stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
      env: { ...opts.env, CAREER_OPS_MERGE_READY_IPC: '1', CAREER_OPS_MERGE_HOLD_MS: '750' },
    });
    merger.once('message', ({ type }) => {
      if (type !== 'merge-tracker-ready') return;
      const child = spawn(exe, [resolve('tracker.mjs'), 'delete', '--num', '2'], opts);
      deletion = once(child, 'exit');
    });
    return merger;
  };
  const state = await claim.commit(async ({ reservedNum }) => {
    const saved = await persistEvaluation({
      spawnFn, execPath: process.execPath, root: dataRoot, coreRoot: process.cwd(),
      markdown, url, today: '2026-12-17', reservedNum, verbatimJd: jd,
    });
    assert.deepEqual(await deletion, [0, null]);
    assert.ok(saved.ok, saved.error);
    assert.equal(saved.num, reservedNum);
  });
  assert.equal(state.step, 'cv');
  assert.ok(state.verified.track);
  assert.equal(reports().length, 1);
  const rows = readFileSync(file, 'utf8');
  assert.match(rows, /\| Keep \|/);
  assert.match(rows, /\| Demo \|/);
  assert.doesNotMatch(rows, /\| Remove \|/);
});

test('heartbeat refreshes the lease; expired non-model attempt cannot write, cancel or refresh its successor', async t => {
  const { request, publish, lease } = fixture(t);
  const evaluation = await claimWork(request);
  await evaluation.commit(publish);
  const track = { ...request, step: 'track' };
  const first = await claimWork({ ...track, leaseMs: 1500 });
  await assert.rejects(first.dispatch(manual, noLaunch), /Not a model/);
  const path = lease(first);
  const currentLease = () => JSON.parse(readFileSync(path, 'utf8'));
  const before = currentLease();
  await sleep(650);
  assert.ok(currentLease().expires > before.expires);
  assert.equal((await claimWork(track)).reason, 'busy');
  writeFileSync(path, JSON.stringify({ ...before, expires: Date.now() - 1 }));
  await assert.rejects(first.heartbeat(), /Expired/);
  const second = await claimWork(track);
  assert.equal(second.claimed, true);
  assert.notEqual(first.state.attempt_id, second.state.attempt_id);
  assert.equal(first.reservedNum, second.reservedNum);
  await assert.rejects(first.commit(() => assert.fail('stale write')), /Stale/);
  await assert.rejects(first.cancel(), /Stale/);
  await assert.rejects(first.heartbeat(), /Stale/);
  await second.heartbeat();
  await second.cancel();
});

test('dead owner: inspect first, keep the verified report or hold the unknown paid outcome', async t => {
  const { request, dataRoot, reports } = fixture(t);
  for (const saved of [true, false]) {
    const url = `https://jobs.example.invalid/${saved}`;
    const payload = { ...request, fingerprint: postingFingerprint(url, inputs.jd) };
    const script = `
      import { writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      import { claimWork } from './lib/automation/claims.mjs';
      const [input] = process.argv.slice(1);
      const { request, text } = JSON.parse(input);
      const claim = await claimWork(request);
      if (!claim.claimed) throw new Error(claim.reason);
      if (text) writeFileSync(join(request.dataRoot, 'reports', claim.reservedNum + '-demo-2026-12-17.md'), text);`;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script,
      JSON.stringify({ request: payload, text: saved && report(url, jd) })],
    { encoding: 'utf8', env: { ...process.env, CAREER_OPS_ROOT: dataRoot } });
    assert.equal(child.status, 0, child.stderr);
    const recovered = await claimWork(payload);
    assert.equal(recovered.claimed, false);
    assert.equal(recovered.state.attempts.length, 1);
    assert.equal(recovered.reason, saved ? 'duplicate' : 'needs_check');
    assert.equal(recovered.state.error, saved ? null : 'outcome_unknown');
    assert.equal((await claimWork(payload)).reason, recovered.reason);
  }
  assert.equal(reports().length, 1);
});

test('same evaluation version dedups despite downstream edits; new evaluation inputs get their own number', async t => {
  const { request, publish, reports } = fixture(t);
  const claim = await claimWork(request);
  await assert.rejects(claim.commit(args => {
    publish(args);
    throw new Error('interrupted after report');
  }), /interrupted/);
  const contact = { ...request, inputs: { ...inputs, contact: inputs.jd } };
  assert.equal((await claimWork(contact)).reason, 'duplicate');
  assert.equal((await claimWork({ ...request, step: 'cv' })).reason, 'not_ready');
  const next = await claimWork({ ...request, inputs: { ...inputs, experience: inputs.jd } });
  assert.notEqual(next.reservedNum, claim.reservedNum);
  await next.cancel();
  assert.equal(reports().length, 1);
});

webTest('replacement sentinel is neither used for publication nor released', async t => {
  const { request, dataRoot, publish, reports } = fixture(t);
  const claim = await claimWork(request);
  const sentinel = join(dataRoot, 'reports', reports()[0]);
  const replacement = JSON.stringify({ token: randomUUID(), pid: process.pid });
  writeFileSync(sentinel, replacement);
  await assert.rejects(claim.dispatch(manual, noLaunch), /reservation changed/);
  assert.equal(readBudget(request).used, 0);
  await assert.rejects(claim.commit(publish), /reservation changed/);
  await claim.cancel();
  assert.equal(readFileSync(sentinel, 'utf8'), replacement);
  assert.equal(reports().length, 1);
});

test('legacy occupancy and results block admission without rewriting batch state', async t => {
  const { request, dataRoot, stateFile, url, batch } = fixture(t);
  const gate = (action, token) => spawnSync(process.execPath, [modulePath, action, dataRoot, token ?? ''],
    { encoding: 'utf8', env: { ...process.env, CAREER_OPS_ROOT: dataRoot } });
  const entered = gate('legacy-enter');
  assert.equal(entered.status, 0, entered.stderr);
  assert.equal(gate('legacy-exit', 'other').status, 1);
  assert.equal((await claimWork(request)).reason, 'legacy_busy');
  assert.equal(gate('legacy-exit', entered.stdout).status, 0);
  const pid = join(batch, 'batch-runner.pid');
  writeFileSync(pid, String(process.pid));
  assert.equal((await claimWork(request)).reason, 'legacy_busy');
  rmSync(pid);
  for (const status of ['processing', 'completed', 'needs_confirmation']) {
    const row = `1\t${url}\t${status}\t-\t-\t017\n`;
    writeFileSync(stateFile, row);
    assert.equal((await claimWork(request)).reason, status === 'processing' ? 'legacy_busy' : 'legacy_result');
    assert.equal(readFileSync(stateFile, 'utf8'), row);
  }
  assert.equal(existsSync(join(dataRoot, 'reports')), false);
});

test('real batch hook refuses active automation and skips verified URLs without rewriting legacy rows',
  { skip: process.platform === 'win32' }, async t => {
    const { request, dataRoot, dir, batch, stateFile, publish, url, reports } = fixture(t);
    mkdirSync(join(dataRoot, 'lib/automation'), { recursive: true });
    symlinkSync(modulePath, join(dataRoot, 'lib/automation/claims.mjs'));
    const runner = join(batch, 'batch-runner.sh');
    copyFileSync('batch/batch-runner.sh', runner);
    writeFileSync(join(batch, 'batch-prompt.md'), 'fixture');
    writeFileSync(join(batch, 'batch-input.tsv'), 'id\turl\tsource\tnotes\n');
    writeFileSync(join(batch, 'claude'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
    const run = () => spawnSync('bash', [runner, '--model', 'fixture'], {
      encoding: 'utf8', timeout: 10_000,
      env: { ...process.env, CAREER_OPS_ROOT: dataRoot, PATH: batch + delimiter + process.env.PATH },
    });
    const claim = await claimWork(request);
    const refused = run();
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /Automation is running/);
    assert.equal(existsSync(join(batch, 'batch-runner.pid')), false);
    assert.ok((await claim.commit(publish)).verified.evaluate);
    const allowed = run();
    assert.equal(allowed.status, 0, allowed.stderr);
    const row = `1\t${url}\tfailed\t-\t-\t017\t-\told\t0\n`;
    writeFileSync(stateFile, row);
    writeFileSync(join(batch, 'batch-input.tsv'),
      `id\turl\tsource\tnotes\n1\t${url}\tdemo\t-\n2\t${url.replace('jobs', 'JOBS')}\r\ninvalid\thttps://\n`);
    const skipped = run();
    assert.equal(skipped.status, 0, skipped.stderr);
    assert.match(skipped.stdout, /SKIP #1: verified automation report/);
    assert.match(skipped.stdout, /SKIP #2: verified automation report/);
    assert.match(skipped.stdout, /No offers to process/);
    assert.equal(readFileSync(stateFile, 'utf8'), row);
    assert.equal(reports().length, 1);
    assert.equal(existsSync(join(dir, 'legacy.owner')), false);
    assert.equal(existsSync(join(batch, 'batch-runner.pid')), false);
  });

test('held admission lock times out without creating a job or reserving a number', async t => {
  const { request, dir, dataRoot } = fixture(t);
  const lock = await acquireDirLock(join(dir, '.admission.lock'), { timeoutMs: 500, retryMs: 5, staleMs: 1000 });
  try {
    await assert.rejects(claimWork(request), { code: 'LOCK_TIMEOUT' });
    assert.deepEqual(listJobs(request), []);
    assert.equal(existsSync(join(dataRoot, 'reports')), false);
  } finally { lock.release(); }
});
