import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import nodeTest from 'node:test';

const hasWeb = existsSync(new URL('../web/src/', import.meta.url));
const test = hasWeb ? nodeTest : nodeTest.skip;
const { guardLinkedInPosting, scheduledPreflight } = hasWeb ? await import('../lib/automation/preflight.mjs') : {};

const url = 'https://www.linkedin.com/comm/jobs/view/9012345678?trk=test';
const alternate = 'https://uk.linkedin.com/jobs/view/platform-analyst-9012345678';
const jd = 'The analyst will document the platform, run integration tests, and report findings to the team. '.repeat(5);
const employerUrl = 'https://careers.example.org/jobs/123';
const verified = { verdict: 'found', live: 'open', sameRole: true, employerUrl };

function fixture(t) {
  const dataRoot = mkdtempSync(resolve('.preflight-fixture-'));
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));
  return { dataRoot, roundId: 'round-1', url };
}

test('the real doctor refusal wins over its exit code and creates no scheduler files', t => {
  const { dataRoot } = fixture(t);
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('CAREER_OPS_')) delete env[key];
  env.CLAUDE_CONFIG_DIR = dataRoot;
  env.CAREER_OPS_ROOT = join(dataRoot, 'plugins', 'cache', 'test-install');
  mkdirSync(env.CAREER_OPS_ROOT, { recursive: true });
  const runner = spawnSync(process.execPath, ['web/scripts/scheduled-jobs-runner.mjs'], { env, encoding: 'utf8' });
  assert.equal(runner.status, 1);
  assert.match(runner.stderr, /CAREER_OPS_ROOT points inside a Claude Code plugin install/);
  assert.deepEqual(readdirSync(env.CAREER_OPS_ROOT), []);
});

test('doctor fails closed on invalid roots and malformed personalization entries', t => {
  const { dataRoot } = fixture(t);
  const base = { data_root: dataRoot, onboardingNeeded: false, missing: [], unpersonalized: [] };
  for (const patch of [
    { data_root: 'relative' }, { data_root: null }, { unpersonalized: [{ path: 'modes/_profile.md' }] },
    { missing: ['resume.md'] }, { onboardingNeeded: 'false' },
  ]) {
    const spawnDoctor = () => ({ status: 0, stdout: JSON.stringify({ ...base, ...patch }) });
    assert.throws(() => scheduledPreflight({ spawnDoctor }), /doctor|onboarding/);
  }
  assert.deepEqual(readdirSync(dataRoot), []);
});

test('a crash inside the extractor leaves a durable pending item across processes and modes', async t => {
  const input = fixture(t);
  const module = new URL('../lib/automation/preflight.mjs', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { guardLinkedInPosting } from ${JSON.stringify(module)};
    const [input] = process.argv.slice(1);
    await guardLinkedInPosting({ ...JSON.parse(input), attempt() { process.kill(process.pid, 'SIGKILL'); } });
  `, JSON.stringify(input)], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(child.signal, 'SIGKILL', child.stderr);
  let calls = 0;
  const resume = { ...input, url: alternate, attempt: () => { calls++; } };
  const pending = await guardLinkedInPosting(resume);
  assert.equal(pending.status, 'pending');
  assert.equal(pending.requeue, false);
  assert.equal(pending.originalUrl, url);
  assert.match(pending.reason, /paste text or provide employer URL/);
  assert.equal((await guardLinkedInPosting({ ...resume, jd })).status, 'pending');
  const checks = [];
  const ready = await guardLinkedInPosting({
    ...resume, confirmEmployer: posting => { checks.push(posting); return verified; },
  });
  assert.equal(checks[0].url, url);
  assert.equal(checks[0].jd, jd);
  assert.deepEqual(ready, { status: 'ready', originalUrl: url, employerUrl, jd, requeue: false });
  assert.equal(calls, 0);
});

test('concurrent modes share one failed CLI attempt, but different rounds and postings do not', async t => {
  const input = fixture(t);
  let calls = 0;
  const attempt = async () => { calls++; throw new Error('CLI extraction failed'); };
  const run = extra => guardLinkedInPosting({ ...input, attempt, ...extra });
  const outcomes = await Promise.all([run(), run({ url: alternate })]);
  assert.ok(outcomes.every(result => result.status === 'pending'));
  assert.equal(calls, 1);
  await run({ roundId: 'round-2' });
  await run({ url: 'https://www.linkedin.com/jobs/view/9123456789' });
  assert.equal(calls, 3);
});

test('title matches, aggregator links and pasted text alone cannot confirm a role', async t => {
  const input = fixture(t);
  let attempts = 0;
  for (const confirmation of [
    { ...verified, sameRole: false }, { ...verified, live: 'unknown' }, { ...verified, employerUrl: alternate },
    { verdict: 'board_without_role', complete: false }, { verdict: 'unidentified' },
  ]) {
    const result = await guardLinkedInPosting({
      ...input, jd, attempt: () => { attempts++; }, confirmEmployer: () => confirmation,
    });
    assert.equal(result.status, 'pending');
    assert.equal(result.jd, undefined);
  }
  assert.equal(attempts, 0);
  const stale = await guardLinkedInPosting({
    ...input, confirmEmployer: () => ({ verdict: 'board_without_role', complete: true }),
  });
  assert.equal(stale.status, 'stale');
});

test('employer URL supplementation can supply the JD without another browser attempt', async t => {
  const input = fixture(t);
  let attempts = 0;
  const attempt = () => { attempts++; return { text: jd, complete: false }; };
  assert.equal((await guardLinkedInPosting({ ...input, attempt })).status, 'pending');
  const result = await guardLinkedInPosting({
    ...input, attempt, employerUrl,
    confirmEmployer: posting => posting.origin === employerUrl ? { ...verified, jd } : null,
  });
  assert.equal(result.status, 'ready');
  assert.equal(attempts, 1);
});

test('a complete JD is reused, and explicit closure takes precedence on all subsequent calls', async t => {
  const input = fixture(t);
  let attempts = 0;
  const attempt = () => { attempts++; return { text: jd, complete: true }; };
  const run = extra => guardLinkedInPosting({ ...input, attempt, confirmEmployer: () => verified, ...extra });
  assert.equal((await run()).status, 'ready');
  assert.equal((await run({ url: alternate })).jd, jd);
  assert.equal((await run({ closedEvidence: 'This job is closed' })).status, 'closed');
  assert.equal((await run({ jd })).status, 'closed');
  assert.equal(attempts, 1);
});
