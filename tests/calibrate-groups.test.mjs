import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(`.calibrate-groups-${randomUUID()}`);
const data = join(root, 'data');
const tracker = join(data, 'applications.md');
const cli = fileURLToPath(new URL('../calibrate.mjs', import.meta.url));
const env = { CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: tracker };
const run = (...args) => spawnSync(process.execPath, [cli, ...args], {
  env: { ...process.env, ...env }, encoding: 'utf8', timeout: 30000,
});

test('groups share the score-band population but omit missing labels independently', t => {
  mkdirSync(data, { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const contents = [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-01-01 | Example | Engineer | 4.49/5 | Evaluated | ✅ | — | [cv-version: A] |',
    '| 2 | 2026-01-01 | Example | Engineer | 4.49/5 | Applied | ✅ | — | [cv-version: A] |',
    '| 3 | 2026-01-01 | Example | Engineer | 4.49/5 | Rejected | ✅ | — | [cv-version: A] |',
    '| 4 | 2026-01-01 | Example | Engineer | 4.50/5 | Rejected | ✅ | — | [cv-version: A] |',
    '| 5 | 2026-01-01 | Example | Engineer | 4.50/5 | Offer | ✅ | — | — |',
    '| 6 | 2026-01-01 | Example | Engineer | N/A | Offer | ✅ | — | [cv-version: B] |',
    '| 7 | 2026-01-01 | Example | Engineer | 3.99/5 | Responded | ✅ | — | [cv-version: B] [job-category: Ops] |',
    '| 8 | 2026-01-01 | Example | Engineer | 3.99/5 | Assessment | ✅ | — | [cv-version: A] [cv-version: B] |',
    '| 9 | 2026-01-01 | Example | Engineer | 4.00/5 | Rejected | ✅ | — | [cv-version: B] [job-category: Ops] |',
  ].join('\n');
  writeFileSync(tracker, contents);
  writeFileSync(join(data, 'status-log.tsv'), [
    '3\t2026-01-02\tApplied\tInterview\treply-watch',
    '3\t2026-01-03\tInterview\tInterview\tset-status',
    '3\t2026-01-04\tInterview\tRejected\tset-status',
    '4\t2026-03-01\tApplied\tRejected\treply-watch',
  ].join('\n'));
  const baseline = run('--json', '--min-band-n=2');
  const grouped = run('--json', '--min-band-n=2', '--split-date=2026-03-01');
  assert.equal(baseline.status, 0, baseline.stderr);
  assert.equal(grouped.status, 0, grouped.stderr);
  const { groups, ...original } = JSON.parse(grouped.stdout);
  assert.deepEqual(original, JSON.parse(baseline.stdout));
  assert.deepEqual([original.resolved, original.inFlight, original.unscored], [4, 3, 1]);
  assert.deepEqual(original.bands.map(b => b.n), [0, 0, 2, 2]);
  const { byCvVersion: cv, byJobCategory: jobs } = groups;
  assert.deepEqual([cv.missing, cv.missingInFlight], [1, 1]);
  const [a, b] = cv.rows;
  assert.deepEqual([a.label, a.n, a.inFlight, a.interviews, a.interviewRate, a.offerRate], ['A', 2, 1, 1, 50, 0]);
  assert.deepEqual([a.earlier.n, a.earlier.interviews, a.later.n, a.later.interviews], [1, 1, 1, 0]);
  assert.deepEqual([b.n, b.inFlight, b.needed, b.interviewRate, b.offerRate], [1, 1, 1, null, null]);
  assert.equal(b.excludedFromSplit, 1, 'no outcome date: never substitute tracker date');
  assert.equal(cv.comparison.kind, 'insufficient');
  assert.deepEqual(jobs.rows.map(r => [r.label, r.n, r.inFlight, r.interviews, r.offers, r.interviewRate]), [
    ['Ops', 1, 1, 0, 0, null],
    ['Software engineering', 3, 2, 2, 1, 67],
  ]);
  const human = run('--groups');
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /A: 1\/2 interviews \(n too small\).*need 3 more/);
  assert.match(human.stdout, /not evidence of causation/);
  assert.equal(run('--split-date', '2026-02-30').status, 2);
  assert.equal(readFileSync(tracker, 'utf8'), contents);
});

test('choose the earlier pair before checking later data, never count rounds or fill a thin holdout', async t => {
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    process.env[key] = value;
  }
  const { computeCalibration, parseOutcomeJournal } = await import('../calibrate.mjs');
  const rows = [];
  const journals = new Map();
  const add = (cvVersion, date, outcome) => {
    const num = rows.length + 1;
    rows.unshift({ num, company: 'Example', status: 'Applied', score: 4.5, cvVersion });
    const entry = type => `## Entry: ${date}\n- **Outcome Type**: ${type}\n`;
    journals.set(num, parseOutcomeJournal(entry('interview_progress').repeat(2) + entry(outcome)));
  };
  const report = () => computeCalibration(rows, journals, {
    splitDate: '2026-04-01', minBandN: 2,
  }).groups.byCvVersion;
  for (let i = 0; i < 2; i++) {
    add('A', '2026-03-31', 'interview_only');
    add('B', '2026-03-31', 'rejected');
    add('B', '2026-04-01', 'hired');
    add('C', '2026-04-01', 'rejected');
  }
  add('A', '2026-04-01', 'no_response');
  add('A', '2026-04-02', 'interview_progress');
  const thin = report();
  const a = thin.rows[0];
  assert.deepEqual([a.earlier.n, a.earlier.interviews, a.later.n, a.later.needed, a.excludedFromSplit], [2, 2, 1, 1, 1]);
  assert.equal(a.later.interviewRate, null);
  assert.deepEqual(thin.comparison, { kind: 'insufficient' });
  add('A', '2026-04-03', 'rejected');
  assert.deepEqual(report().comparison, { higherEarlier: 'A', lowerEarlier: 'B', kind: 'not-repeated' });
  for (const [num, journal] of journals) {
    if (journal.outcomeDate < '2026-04-01' || journal.latestType === 'interview_progress') continue;
    const cv = rows.find(r => r.num === num).cvVersion;
    journals.set(num, { ...journal, latestType: cv === 'A' ? 'interview_only' : 'rejected' });
  }
  assert.deepEqual(report().comparison, { higherEarlier: 'A', lowerEarlier: 'B', kind: 'held' });
  rows.length = 0;
  journals.clear();
  for (const date of ['2026-03-31', '2026-04-02']) {
    for (let i = 0; i < 7; i++) {
      const outcome = i < 4 ? 'interview_only' : 'rejected';
      if (i < 6) add('A', date, outcome);
      add('B', date, outcome);
    }
  }
  assert.deepEqual(report().comparison, { kind: 'flat' }, '4/6 vs 4/7 is below ten percentage points');
});
