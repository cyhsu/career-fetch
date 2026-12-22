import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { briefing, readTracking, trackingAction, trackingReviews } from '../lib/tracking.mjs';

const now = new Date(2026, 11, 18, 9, 15);
const settings = { provider: 'google', account: 'candidate@example.test', daily: '09:00' };
const event = {
  kind: 'inbox', id: 'private-provider-id', at: new Date(now.getTime() - 10_000).toISOString(),
  address: 'hr@fictional.example', subject: 'Interview invitation: Fictional Works – Backend Engineer',
  text: 'We would like to invite you to an interview.',
};
const interview = {
  ...event, kind: 'calendar', id: 'meeting', subject: 'Interview: Fictional Works – Backend Engineer',
  at: new Date(now.getTime() + 86_400_000).toISOString(),
};

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'tracking-local-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of ['CAREER_OPS_TRACKER', 'CAREER_OPS_PROFILE', 'CAREER_OPS_REPLY_CANDIDATES', 'CAREER_OPS_FOLLOWUPS']) {
    const previous = process.env[name];
    delete process.env[name];
    t.after(() => { if (previous !== undefined) process.env[name] = previous; else delete process.env[name]; });
  }
  const tracker = join(root, 'data', 'applications.md');
  mkdirSync(join(root, 'data'));
  writeFileSync(tracker, [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 2 | 2020-01-01 | Fictional Works | Backend Engineer | 4/5 | Applied | - | - | private note |',
    '| 7 | 2020-01-02 | Fictional Works | Frontend Engineer | 4/5 | Rejected | - | - | |',
  ].join('\n'));
  const run = (action, overrides = {}) => trackingAction({ root, action, now, settings, ...overrides });
  return { run, root, tracker };
}

test('no remote read before opt-in or before the local time; one sync per day across concurrent ticks', async t => {
  const { run, root, tracker } = fixture(t);
  const original = readFileSync(tracker, 'utf8');
  let calls = 0;
  const notifications = [];
  const deps = {
    async readProvider(input) {
      calls++;
      assert.deepEqual(input, { provider: 'google', account: settings.account, now });
      return [event, event, interview, { ...event, kind: 'sent' }];
    },
    notify: data => notifications.push(data),
  };
  await run('tick', deps);
  await assert.rejects(run('sync', deps), /Configure/);
  await run('configure', { ...deps, settings: { ...settings, daily: null } });
  await run('tick', deps);
  await run('configure', deps);
  await run('tick', { ...deps, now: new Date(2026, 11, 18, 8, 59) });
  assert.equal(calls, 0);
  await Promise.all([run('tick', deps), run('tick', deps)]);
  assert.equal(calls, 1);
  assert.deepEqual(notifications, [{ replies: 1, followups: 1, interviews: 1 }]);
  assert.equal(readFileSync(tracker, 'utf8'), original);
  assert.equal(readTracking(root).events.length, 3);
  const cache = join(root, 'data', 'tracking', 'events.json');
  if (process.platform !== 'win32') assert.equal(statSync(cache).mode & 0o777, 0o600);
  assert.ok(!readFileSync(cache, 'utf8').includes(event.id));
  const result = briefing(root, undefined, now);
  assert.equal(result.appointments[0].num, 2);
  assert.equal(result.actionable, 1);
  assert.match(result.drafts[0].zh, /Backend Engineer/);
  assert.doesNotMatch(JSON.stringify(result), /private note|candidate@example|hr@fictional/);
  assert.equal(trackingReviews(root).reviews[0].preview.target, 'Interview');
  await run('disconnect');
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(cache, 'utf8'))), ['disconnected']);
  await run('tick', deps);
  assert.equal(calls, 1);
  assert.equal(trackingReviews(root).reviews.length, 0);
});

test('a failed or inconsistent poll retains the last complete snapshot; cancellation removes an interview', async t => {
  const { root, run } = fixture(t);
  await run('configure');
  await run('sync', { readProvider: () => [interview, event] });
  await assert.rejects(run('configure', { settings: { ...settings, provider: 'microsoft' } }), /Disconnect/);
  await assert.rejects(run('sync', { readProvider: () => [event, { ...event, text: 'Conflict' }] }), /Conflicting/);
  assert.equal(readTracking(root).failed, true);
  assert.equal(readTracking(root).events.length, 2);
  const old = { ...event, id: 'old', at: '2020-01-01T00:00:00Z' };
  await run('sync', { readProvider: () => [old, event] });
  assert.equal(readTracking(root).failed, false);
  assert.deepEqual(briefing(root, undefined, now).appointments, []);
  assert.equal(readTracking(root).events.length, 1);
  await run('sync', { readProvider: () => [{ ...event, subject: 'Fictional Works – Backend Engineer' }] });
  assert.equal(briefing(root, undefined, now).actionable, 0, 'a weak invitation alone stays unconfirmed');
});

test('a failed notification retries only delivery; disabled follow-ups produce no drafts', async t => {
  const { root, run } = fixture(t);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'profile.yml'), 'follow_ups:\n  enabled: false\n');
  await run('configure');
  await assert.rejects(run('tick', {
    readProvider: () => [event], notify() { throw new Error('offline'); },
  }), /offline/);
  const result = await run('tick', { readProvider: () => assert.fail('duplicate poll'), notify() {} });
  assert.equal(result.followups, 0);
  assert.equal(result.replies, 1);
});

test('a 23:59 schedule runs once on the first tick after midnight, never for a day before opt-in', async t => {
  const { run } = fixture(t);
  await run('configure', { settings: { ...settings, daily: '23:59' } });
  const calls = [];
  const tick = date => run('tick', { now: date, readProvider: () => [], notify: () => calls.push(date) });
  await tick(new Date(2026, 11, 18, 23, 45));
  assert.equal(calls.length, 0);
  await tick(new Date(2026, 11, 19, 0, 0));
  await tick(new Date(2026, 11, 19, 0, 15));
  assert.equal(calls.length, 1);
});

test('refresh reads changed cadence from the selected profile without restarting Web', t => {
  const { root } = fixture(t);
  process.env.CAREER_OPS_PROFILE = 'alternate.yml';
  const file = join(root, 'alternate.yml');
  writeFileSync(file, 'followup_cadence:\n  applied_first_days: 10000\n');
  assert.equal(briefing(root).drafts.length, 0);
  writeFileSync(file, 'followup_cadence:\n  applied_first_days: 2\n');
  assert.equal(briefing(root).drafts.length, 1);
});
