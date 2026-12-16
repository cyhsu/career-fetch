// tests/auto-apply-gate.test.mjs — the deterministic gates of the opt-in
// auto-apply mode (#16): score floor, daily cap, one auto-submission per report,
// and evidence screenshots inside the data root.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { check, loadSettings, record } from '../auto-apply-gate.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const NOW = new Date(2026, 11, 16, 12, 0, 0);
const TODAY = '2026-12-16';

function fixture({ profile = '', scores = { 1: '4.2/5', 2: '3.9/5' }, log = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'co-auto-apply-'));
  mkdirSync(join(root, 'reports'));
  mkdirSync(join(root, 'config'));
  mkdirSync(join(root, 'data'));
  for (const [n, score] of Object.entries(scores)) {
    writeFileSync(join(root, 'reports', `${String(n).padStart(3, '0')}-acme-2026-12-01.md`),
      `# Acme\n\n**Score:** ${score}\n**URL:** https://jobs.example.com/acme/${n}\n`);
  }
  writeFileSync(join(root, 'config', 'profile.yml'), profile);
  if (log.length) writeFileSync(join(root, 'data', 'auto-apply-log.jsonl'), log.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return { root, profilePath: join(root, 'config', 'profile.yml') };
}

const entry = (date, report = 'reports/099-other-2026-12-01.md') => ({ date, report });

test('score floor defaults to 4.0 and follows auto_apply.min_score', () => {
  const a = fixture();
  try {
    assert.equal(check({ report: '1', dataRoot: a.root, profilePath: a.profilePath, now: NOW }).allowed, true);
    const low = check({ report: '2', dataRoot: a.root, profilePath: a.profilePath, now: NOW });
    assert.equal(low.allowed, false);
    assert.match(low.reasons.join(), /3\.9 is below auto_apply\.min_score 4/);
  } finally { rmSync(a.root, { recursive: true, force: true }); }

  const b = fixture({ profile: 'auto_apply:\n  min_score: 3.5\n' });
  try {
    assert.equal(check({ report: '2', dataRoot: b.root, profilePath: b.profilePath, now: NOW }).allowed, true);
  } finally { rmSync(b.root, { recursive: true, force: true }); }
});

test('daily cap counts only today and defaults to 30', () => {
  const yesterday = Array.from({ length: 40 }, () => entry('2026-12-15'));
  const a = fixture({ log: [...yesterday, ...Array.from({ length: 29 }, () => entry(TODAY))] });
  try {
    const r = check({ report: '1', dataRoot: a.root, profilePath: a.profilePath, now: NOW });
    assert.equal(r.allowed, true);
    assert.equal(r.usedToday, 29);
  } finally { rmSync(a.root, { recursive: true, force: true }); }

  const b = fixture({ profile: 'auto_apply:\n  daily_cap: 2\n', log: [entry(TODAY), entry(TODAY)] });
  try {
    const r = check({ report: '1', dataRoot: b.root, profilePath: b.profilePath, now: NOW });
    assert.equal(r.allowed, false);
    assert.match(r.reasons.join(), /daily cap reached: 2\/2/);
  } finally { rmSync(b.root, { recursive: true, force: true }); }
});

test('a report is auto-submitted at most once', () => {
  const a = fixture({ log: [entry('2026-12-01', 'reports/001-acme-2026-12-01.md')] });
  try {
    const r = check({ report: '1', dataRoot: a.root, profilePath: a.profilePath, now: NOW });
    assert.equal(r.allowed, false);
    assert.match(r.reasons.join(), /already auto-submitted on 2026-12-01/);
  } finally { rmSync(a.root, { recursive: true, force: true }); }
});

test('invalid settings are an error, not a silent default', () => {
  for (const profile of ['auto_apply:\n  min_score: 6\n', 'auto_apply:\n  daily_cap: 0\n', 'auto_apply:\n  daily_cap: 2.5\n', 'auto_apply: yes\n']) {
    const a = fixture({ profile });
    try {
      assert.throws(() => loadSettings(a.profilePath), /auto_apply/);
    } finally { rmSync(a.root, { recursive: true, force: true }); }
  }
});

test('record needs both screenshots inside output/diagnostics/auto-apply and logs the report URL', () => {
  const a = fixture();
  try {
    const dir = join(a.root, 'output', 'diagnostics', 'auto-apply');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'b.png'), 'png');
    writeFileSync(join(dir, 'a.png'), 'png');
    writeFileSync(join(a.root, 'outside.png'), 'png');
    assert.throws(() => record({ report: '1', before: 'outside.png', after: 'output/diagnostics/auto-apply/a.png', dataRoot: a.root, now: NOW }), /--before must be inside/);
    assert.throws(() => record({ report: '1', before: 'output/diagnostics/auto-apply/b.png', after: 'output/diagnostics/auto-apply/missing.png', dataRoot: a.root, now: NOW }), /missing or empty/);

    const e = record({ report: '1', before: 'output/diagnostics/auto-apply/b.png', after: 'output/diagnostics/auto-apply/a.png', dataRoot: a.root, now: NOW });
    assert.equal(e.url, 'https://jobs.example.com/acme/1');
    assert.equal(readFileSync(join(a.root, 'data', 'auto-apply-log.jsonl'), 'utf-8').trim().split('\n').length, 1);
    assert.equal(check({ report: '1', dataRoot: a.root, profilePath: a.profilePath, now: NOW }).allowed, false);
  } finally { rmSync(a.root, { recursive: true, force: true }); }
});

test('CLI exits 0 when allowed and 2 when blocked', () => {
  const a = fixture();
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CAREER_OPS_')));
    const run = (n) => spawnSync(process.execPath, [join(ROOT, 'auto-apply-gate.mjs'), 'check', '--report', n], { env: { ...env, CAREER_OPS_ROOT: a.root }, encoding: 'utf-8' });
    assert.equal(run('1').status, 0);
    const blocked = run('2');
    assert.equal(blocked.status, 2);
    assert.match(blocked.stdout, /BLOCKED/);
  } finally { rmSync(a.root, { recursive: true, force: true }); }
});
