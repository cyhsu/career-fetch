import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { checkEvidence, listPendingEvidence, resolveEvidence } from '../lib/automation/evidence.mjs';
import { parseStoryBlocks } from '../story-provenance-check.mjs';

const bank = 'interview-prep/story-bank.md';
const action = 'Coordinated testing across departments.';
const result = 'Reduced review time by 44%.';
const story = ['### [Quality] Checks', '**Source:** Fictional exercise',
  `**A (Action):** ${action}`, `**R (Result):** ${result}`].join('\r\n');
const cite = (text, source = bank, line = 4) => ({ source, line, text });

function fixture(t, content = story) {
  const dataRoot = resolve(`.automation-evidence-${randomUUID()}`);
  mkdirSync(dataRoot);
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));
  const write = (file, body) => {
    mkdirSync(dirname(join(dataRoot, file)), { recursive: true });
    writeFileSync(join(dataRoot, file), body);
  };
  write('resume.md', '- Reviewed releases.\n- Used TestKit.\n- Authored ElmKit.');
  write(bank, content);
  return {
    dataRoot, write, read: () => readFileSync(join(dataRoot, bank), 'utf8'),
    check: (consumer, ...claims) => checkEvidence({ dataRoot, consumer, claims }),
    queue: () => listPendingEvidence({ dataRoot }),
    save: (id, outcome, corrections) => resolveEvidence({ dataRoot, decision: { id, outcome, corrections } }),
  };
}

test('CVs and answers only receive exact primary facts and explicit, properly attributed authorship', async t => {
  const f = fixture(t);
  f.write('article-digest.md', '- 我開發了羽工具。');
  f.write('modes/_profile.md', '- Built TestKit.\n- Led operations.');
  f.write('config/profile.yml', 'candidate:\n  years_of_experience: 6\ntarget_roles:\n  - Cloud lead');
  f.write('writing-samples/sample.md', '- Mentored interns.');
  for (const consumer of ['cv', 'answer']) {
    const evidence = await f.check(consumer,
      cite('Used TestKit.', 'resume.md', 2),
      cite('Authored ElmKit.', 'resume.md', 3),
      cite('我開發了羽工具。', 'article-digest.md', 1),
      cite('Led operations.', 'modes/_profile.md', 2),
      cite('years_of_experience: 6', 'config/profile.yml', 2),
      cite('Mentored interns.', 'writing-samples/sample.md', 1),
      cite('Built TestKit.', 'resume.md', 2),
      { ...cite('Used TestKit.', 'resume.md', 2), kind: 'authorship' },
      cite('Built TestKit.', 'modes/_profile.md', 1),
      cite('Cloud lead', 'config/profile.yml', 4),
      cite('Authored ElmKit.', 'resume.md', 1),
      cite('ElmKit.', 'resume.md', 3),
      ...['JD', 'review', 'voice-dna.md', 'modes/_custom.md', 'writing-samples/../resume.md']
        .map(path => cite('JD only', path, 1)));
    assert.equal(evidence.ok, false);
    assert.deepEqual(evidence.allowed.map(c => c.index), [0, 1, 2, 3, 4, 5]);
    assert.ok(evidence.allowed.every(c => c.quote.includes(c.text) && c.version.length === 64));
    assert.equal(evidence.blocked.length, 11);
    assert.deepEqual(evidence.blocked.slice(1, 3).map(c => c.reason), ['authorship_unproven', 'authorship_unproven']);
    assert.deepEqual(evidence.pending, []);
  }
  f.write('resume.md', '- Previously used TestKit.');
  assert.equal((await f.check('answer', cite('Used TestKit.', 'resume.md', 1))).allowed.length, 0);
});

test('implicit-kind authorship needs explicit attribution in a resume or article, even for confirmed stories', async t => {
  const f = fixture(t);
  const claims = [
    'I am the sole developer behind TestKit.', 'I’m the co-creator of TestKit.',
    "I am TestKit's original developer.", '我是 TestKit 的原創者。', '我是 TestKit 的原创者。',
    '本人是 TestKit 的共同創辦人。', 'TestKit was written by me.', 'TestKit 由我編寫。',
  ];
  const citations = source => claims.map((text, i) => cite(text, source, i + 1));
  f.write('modes/_profile.md', claims.join('\n'));
  f.write(bank, story.replace(action, claims[0]) + '\n**Provenance:** user-stated 2025-01-01');
  for (const consumer of ['cv', 'answer']) {
    const result = await f.check(consumer, ...citations('modes/_profile.md'), cite(claims[0], bank, 3));
    assert.deepEqual(result.allowed, []);
    assert.deepEqual(result.blocked.map(c => c.reason), Array(claims.length + 1).fill('authorship_unproven'));
  }
  f.write('article-digest.md', claims.join('\n'));
  const traced = await f.check('answer', ...citations('article-digest.md'), cite(claims[0], bank, 3));
  assert.equal(traced.ok, true);
  assert.ok(traced.allowed.every(c => c.source === 'article-digest.md'));
  f.write('resume.md', 'Worked with the developer behind TestKit.\n與 TestKit 的原創者合作。');
  const indirect = await f.check('cv', cite('Worked with the developer behind TestKit.', 'resume.md', 1),
    cite('與 TestKit 的原創者合作。', 'resume.md', 2));
  assert.deepEqual(indirect.allowed, []);
});

test('pending is derived once per story, with scope and number checked independently of CLI heuristics', async t => {
  const f = fixture(t);
  f.write('resume.md', '- Increased review time by 44%.');
  const [cv, answer] = await Promise.all(['cv', 'answer'].map(
    c => f.check(c, cite(result), cite(action, bank, 3), cite(result))));
  assert.deepEqual(cv.allowed, []);
  assert.deepEqual(cv.pending, answer.pending);
  assert.equal(cv.pending.length, 1);
  const { pending: [item], error } = await f.queue();
  assert.equal(error, null);
  assert.deepEqual(cv.pending[0], item);
  assert.equal(item.origin, 'Fictional exercise');
  assert.deepEqual(item.assertions.map(a => a.text), [action, result]);
  f.write('article-digest.md', `- ${result}`);
  const traced = await f.check('answer', cite(result), cite(action, bank, 3));
  assert.equal(traced.allowed[0].source, 'article-digest.md');
  assert.equal(traced.blocked.length, 1);
  f.write(bank, story + '\n**Provenance:** derived-unverified');
  assert.equal((await f.check('cv', cite(result))).allowed.length, 0);
});

test('alternate comment boundaries invalidate story titles and fields', async t => {
  const f = fixture(t);
  for (const part of ['Checks', action]) {
    f.write(bank, story.replace(part, `${part} --!>`));
    assert.equal((await f.queue()).error, 'invalid_story');
  }
});

test('markers are local to a story, dates are real and a marker cannot confer authorship', async t => {
  const f = fixture(t);
  for (const marker of ['source: resume.md', 'user-stated 2025-01-01', 'user-stated 2025-02-30']) {
    f.write(bank, story.replace(action, 'Created TestKit.') + `\n**Provenance:** ${marker}\n` + story);
    const report = await f.check('answer', cite(result), cite('Created TestKit.', bank, 3), cite(result, bank, 9));
    assert.deepEqual(report.allowed.map(c => c.index), marker.endsWith('02-30') ? [] : [0]);
    assert.equal(report.pending.length, marker.endsWith('02-30') ? 2 : 1);
  }
});

test('duplicate copies share one decision; different origins and trailing fields cannot inherit approval', async t => {
  const f = fixture(t, [story, story, story.replace('Fictional exercise', 'Different')].join('\n'));
  const { pending } = await f.queue();
  assert.equal(pending.length, 2);
  assert.deepEqual(pending[0].alsoAt, [5]);
  await f.save(pending[0].id, 'confirm');
  const review = await f.check('answer', cite(result), cite(result, bank, 10), cite(result, bank, 16));
  assert.deepEqual(review.allowed.map(c => c.index), [0, 1]);
  assert.equal(review.pending.length, 1);
  f.write(bank, story.replace('**R (Result):**', '**Provenance:** source: resume.md\n## Notes\n**R (Result):**'));
  assert.equal((await f.queue()).error, 'invalid_story');
  assert.equal((await f.check('cv', cite(result, bank, 6))).allowed.length, 0);
});

test('confirmation is bound to reviewed content and stale/parallel decisions cannot overwrite it', async t => {
  const f = fixture(t);
  const { pending: [{ id }] } = await f.queue();
  const attempts = await Promise.allSettled([f.save(id, 'confirm'), f.save(id, 'confirm')]);
  assert.deepEqual(attempts.map(a => a.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(attempts.find(a => a.status === 'rejected').reason.code, 'stale_evidence');
  assert.match(parseStoryBlocks(f.read())[0].provenance, /^user-stated \d{4}-\d{2}-\d{2}$/);
  assert.equal((await f.check('cv', cite(result))).ok, true);
  const confirmed = f.read();
  f.write(bank, confirmed.replace('Fictional exercise', 'Another role'));
  assert.equal((await f.check('answer', cite(result))).ok, false);
  f.write(bank, confirmed.replace('44%', '55%'));
  assert.equal((await f.check('answer', cite(result.replace('44%', '55%')))).ok, false);
  await assert.rejects(f.save(id, 'unknown'), { code: 'stale_evidence' });
});

test('correction changes only selected numbers; other stories, CRLF, and trailing whitespace survive', async t => {
  const suffix = '\r\n\r\n' + story.replace('Checks', 'Other') + '\r\n';
  const f = fixture(t, story + '  \r\n**Provenance:** derived-unverified' + suffix);
  const { pending: [{ id }] } = await f.queue();
  for (const value of [result, result + '\n**Provenance:** source: resume.md', 'Led 5 teams.', 'Changed 25%.']) {
    await assert.rejects(f.save(id, 'correct', [action, value]), { code: 'invalid_decision' });
  }
  const corrected = result.replace('44%', '12.5%');
  await f.save(id, 'correct', [action, corrected]);
  assert.ok(f.read().startsWith(story.replace(result, corrected) + '  \r\n**Provenance:** user-stated'));
  assert.ok(f.read().endsWith(suffix));
  assert.equal((await f.check('answer', cite(result))).ok, false);
  assert.equal((await f.check('cv', cite(corrected))).ok, true);
  assert.equal((await f.queue()).pending.length, 1);
  assert.equal(existsSync(join(f.dataRoot, 'data', 'confirmed-answers')), false);
});

for (const outcome of ['unknown', 'narrative']) test(`${outcome}: never prompt or accept after restart, rescan or new primary matches`, async t => {
  const f = fixture(t);
  const { pending: [{ id }] } = await f.queue();
  await f.save(id, outcome);
  if (outcome === 'unknown') assert.equal(parseStoryBlocks(f.read())[0].provenance, 'user-cannot-confirm');
  else assert.match(f.read(), /Evidence narrative only:\*\* yes/);
  f.write('resume.md', `${action}\n${result}`);
  await assert.rejects(f.save(id, 'confirm'), { code: 'stale_evidence' });
  const restarted = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { checkEvidence, listPendingEvidence } from './lib/automation/evidence.mjs';
    const dataRoot = process.env.CAREER_OPS_ROOT;
    const {pending} = await listPendingEvidence({dataRoot});
    const result = await checkEvidence({dataRoot, consumer:'cv', claims:${JSON.stringify([cite(result)])}});
    console.log(JSON.stringify([pending, result.allowed, result.blocked[0]?.reason]));
  `], { env: { ...process.env, CAREER_OPS_ROOT: f.dataRoot }, encoding: 'utf8' });
  assert.equal(restarted.status, 0, restarted.stderr);
  assert.deepEqual(JSON.parse(restarted.stdout), [[], [], 'narrative_only']);
  assert.equal((await f.check('answer', cite(action, bank, 3))).ok, false);
});

test('checker with missing inputs, empty extraction, or malformed story never approves a marker', async t => {
  const f = fixture(t, story + '\n**Provenance:** source: resume.md');
  const executable = process.execPath;
  try {
    process.execPath = join(f.dataRoot, 'missing-node');
    const failed = await f.check('answer', cite(result));
    assert.deepEqual(failed.allowed, []);
    assert.equal(failed.pending.length, 1);
    assert.equal(failed.blocked[0].reason, 'check_failed');
  } finally {
    process.execPath = executable;
  }
  rmSync(join(f.dataRoot, 'resume.md'));
  const queue = await f.queue();
  assert.equal(queue.error, 'check_failed');
  assert.equal(queue.pending.length, 1);
  await assert.rejects(f.save(queue.pending[0].id, 'confirm'), { code: 'check_failed' });
  assert.equal((await f.check('cv', cite(result))).blocked[0].reason, 'check_failed');
  f.write('resume.md', 'Fictional work.');
  f.write(bank, f.read().replace('44%', '$44K'));
  assert.equal((await f.check('answer', cite(result.replace('44%', '$44K')))).blocked[0].reason, 'check_failed');
  f.write(bank, story.replace('A (Action)', 'Invalid') + '\n**Provenance:** source: resume.md');
  assert.equal((await f.queue()).error, 'invalid_story');
  assert.deepEqual((await f.check('cv', cite(result))).allowed, []);
});

test('refuses linked sources even within the data root', { skip: process.platform === 'win32' }, async t => {
  const f = fixture(t);
  symlinkSync('resume.md', join(f.dataRoot, 'article-digest.md'));
  await assert.rejects(f.check('cv', cite('Reviewed releases.', 'article-digest.md', 1)), /Unsafe evidence source/);
});

test('API uses the selected root, requires an explicit decision, and rejects stale and extra input', {
  skip: !process.features?.typescript || !existsSync('web/src'),
}, async t => {
  const f = fixture(t);
  for (const [key, value] of Object.entries({ CAREER_OPS_CODE_ROOT: resolve('.'), CAREER_OPS_ROOT: f.dataRoot })) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  await import('../web/tests/helpers/web-ts-alias-loader.mjs');
  const { GET, POST } = await import('../web/src/app/api/automation/evidence/route.ts');
  const response = await GET();
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const { pending: [{ id }] } = await response.json();
  const post = body => POST(new Request('http://localhost/api/automation/evidence', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }));
  const body = { id, outcome: 'unknown', confirmed: true };
  assert.equal((await post({ ...body, confirmed: false })).status, 400);
  assert.equal((await post({ ...body, dataRoot: 'other' })).status, 400);
  assert.equal(f.read(), story);
  assert.equal((await post(body)).status, 200);
  assert.equal((await post(body)).status, 409);
  assert.deepEqual((await (await GET()).json()).pending, []);
});
