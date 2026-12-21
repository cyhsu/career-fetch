import assert from 'node:assert/strict';
import { ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { Socket } from 'node:net';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRehearsal, runRehearsal } from '../lib/automation/rehearsal.mjs';

const EMPTY = { reports: [], pending: [], merged: [], tracker: null };

test('call numbers select actual CLI outcomes; only timeout advances the virtual deadline', async t => {
  const startMs = Date.UTC(2026, 2, 17, 23, 59, 20);
  const replies = ['incomplete', 'rate-limit', 'timeout', 'rate-limit', 'ok'];
  const fixture = await createRehearsal({ replies, startMs });
  t.after(() => fixture.close());
  const first = await fixture.invoke();
  assert.equal(first.outcome, 'incomplete');
  assert.equal(first.evaluation, undefined);
  assert.throws(() => fixture.clock.advance(-1), /advance/);
  fixture.clock.advance(10_000);
  const result = await fixture.run();
  assert.deepEqual(result.calls, replies.map((outcome, i) => ({
    number: i + 1, outcome, at: startMs + [0, 10_000, 10_000, 40_000, 40_000][i],
  })));
  assert.match(result.artifacts.reports[0].text, /\*\*Date:\*\* 2026-03-18/);
  await assert.rejects(fixture.invoke(), /No scripted/);
});

test('a clean exit with truncated output is not success; no report or tracker is created', async () => {
  const result = await runRehearsal({ replies: ['timeout', 'rate-limit', 'incomplete'] });
  assert.equal(result.status, 'incomplete');
  assert.deepEqual(result.artifacts, EMPTY);
});

test('the local posting changes independently of other roots; closure and outage spend no calls', async t => {
  const a = await createRehearsal();
  t.after(() => a.close());
  const b = await createRehearsal();
  t.after(() => b.close());
  assert.notEqual(a.root, b.root);
  assert.notEqual(a.url, b.url);
  assert.equal(new URL(a.url).hostname, '127.0.0.1');
  await assert.rejects(a.readPosting(b.url), /Only the active/);
  await assert.rejects(a.readPosting('https://outside.invalid/'), /Only the active/);
  for (const [state, status] of [['closed', 410], ['unavailable', 503]]) {
    a.setSite(state);
    assert.equal((await a.readPosting()).status, status);
    assert.deepEqual(await a.run(), { status: state, calls: [], artifacts: EMPTY });
  }
  const { body } = await b.readPosting();
  const result = await b.run();
  assert.ok(result.artifacts.reports[0].text.endsWith(`## Job Description (archived verbatim)\n\n${body}\n`));
  assert.deepEqual(readdirSync(a.root), []);
});

test('invalid scripts and transport, executable or data-root overrides fail closed', async () => {
  for (const scenario of [
    null, [], { replies: [] }, { replies: ['missing'] }, { interruptAt: 'unknown' }, { site: 'unknown' },
    { url: 'https://outside.invalid/' }, { cli: 'real' }, { root: '.' }, { startMs: NaN },
  ]) await assert.rejects(runRehearsal(scenario), /[Rr]ehearsal/);
});

test('a failed fake CLI launch cleans up without retrying another executable', async t => {
  let root;
  const launches = t.mock.method(ChildProcess.prototype, 'spawn', options => {
    root = options.cwd;
    throw new Error('Synthetic launch failure');
  });
  await assert.rejects(runRehearsal({ replies: ['timeout', 'ok'] }), /Synthetic launch failure/);
  assert.equal(launches.mock.callCount(), 1);
  assert.equal(existsSync(root), false);
});

for (const point of ['before-report', 'after-report', 'after-merge']) {
  test(`worker interruption ${point} leaves only artifacts already published`, async t => {
    const fixture = await createRehearsal({ interruptAt: point });
    t.after(() => fixture.close());
    const { status, artifacts } = await fixture.run();
    assert.equal(status, point);
    const reports = join(fixture.root, 'reports');
    // The child really exited without its finally releasing the reservation.
    assert.ok(existsSync(join(reports, '001-RESERVED.md')));
    if (point === 'before-report') {
      assert.deepEqual(artifacts, EMPTY);
      assert.deepEqual(readdirSync(reports), ['001-RESERVED.md']);
      return;
    }
    assert.equal(artifacts.reports.length, 1);
    const [report] = artifacts.reports;
    assert.equal(readFileSync(join(reports, report.name), 'utf8'), report.text);
    const merged = point === 'after-merge';
    assert.equal(artifacts.pending.length, merged ? 0 : 1);
    assert.equal(artifacts.merged.length, merged ? 1 : 0);
    const [tsv] = merged ? artifacts.merged : artifacts.pending;
    assert.match(tsv.text, /^num\tdate\tcompany\trole\tstatus\tscore\t/);
    assert.ok(tsv.text.includes(`[001](reports/${report.name})`));
    if (!merged) assert.equal(artifacts.tracker, null);
    else {
      assert.ok(artifacts.tracker.includes(`[001](../reports/${report.name})`));
      assert.equal(artifacts.tracker.match(/\| Evaluated \|/g)?.length, 1);
      assert.doesNotMatch(artifacts.tracker, /\| Applied \|/);
    }
  });
}

test('three dry runs are byte-identical, use only loopback and isolated Node children, then clean up', async t => {
  const modulePath = fileURLToPath(new URL('../lib/automation/rehearsal.mjs', import.meta.url));
  const roots = new Set();
  const spawn = ChildProcess.prototype.spawn;
  const launches = t.mock.method(ChildProcess.prototype, 'spawn', function (options) {
    assert.equal(options.file, process.execPath);
    assert.equal(options.args.at(-1), modulePath);
    assert.ok(options.envPairs.includes(`CAREER_OPS_ROOT=${options.cwd}`));
    assert.ok(options.envPairs.includes('PATH='));
    assert.ok(!options.envPairs.some(pair => /^(NODE_OPTIONS|CAREER_OPS_(TRACKER|PROFILE|DATA_DIR))=/.test(pair)));
    roots.add(options.cwd);
    return spawn.call(this, options);
  });
  const connect = Socket.prototype.connect;
  const requests = t.mock.method(Socket.prototype, 'connect', function (...args) {
    const [options] = Array.isArray(args[0]) ? args[0] : args;
    assert.equal(options.host, '127.0.0.1');
    return connect.apply(this, args);
  });
  const scenario = { replies: ['rate-limit', 'timeout', 'incomplete', 'ok'] };
  const results = [];
  for (let i = 0; i < 3; i++) results.push(await runRehearsal(scenario));
  assert.equal(results[0].status, 'ok');
  assert.deepEqual(results[1], results[0]);
  assert.deepEqual(results[2], results[0]);
  assert.equal(requests.mock.callCount(), 12);
  assert.equal(launches.mock.callCount(), 15);
  assert.equal(roots.size, 3);
  for (const root of roots) assert.equal(existsSync(root), false);
});
