import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { confirmedIntake, reviewIntake } from '../lib/automation/intake.mjs';
import { detectPdfExtractor } from '../intake.mjs';

const source = (path, text) => ({ path, text, status: 'new' });
const quotes = review => review.items.map(item => item.evidence[0].quote);

test('same employer and even identical bullets do not identify a role; exact copies retain every location', () => {
  const text = '## Experience\r\n### North | Analyst | 2019–2020\r\n- Wrote reports\r\n'
    + '### North | Engineer | 2021–2023\r\n- Wrote reports\r\n- Wrote REPORTS';
  const review = reviewIntake([source('resume/a.md', text), source('cv/b.md', text)]);
  assert.equal(review.blocks.length, 2);
  assert.equal(review.items.length, 5);
  assert.equal(quotes(review).filter(q => q === '- Wrote reports').length, 2);
  assert.ok(review.items.every(item => item.evidence.length === 2));
  assert.deepEqual(review.items.at(-1).evidence.map(e => [e.source, e.line]), [
    ['documents/resume/a.md', 6], ['documents/cv/b.md', 6],
  ]);
  assert.ok(review.comparisons.some(c => c.check.includes('title-or-name') && c.check.includes('dates')));
});

test('translations, project aliases and conflicting metrics stay separate for a human', () => {
  const review = reviewIntake([
    source('english.txt', 'Experience\nNorth | Engineer | 2021–2023\n• Reduced latency by 30%'),
    source('chinese.md', '## 工作經歷\n### 北方 | 工程師 | 2021–2023\n- 延遲減少 30%'),
    source('a.md', '## Projects\n### Kite\n- Processed 1,200 files'),
    source('b.md', '## Projects\n### Swift\n- Processed 1,400 files'),
  ]);
  const [english, chinese, kite, swift] = review.blocks;
  assert.equal(review.items.length, 8);
  assert.ok(review.comparisons.some(c => c.blocks.includes(english.id) && c.blocks.includes(chinese.id)));
  assert.ok(review.comparisons.some(c => c.blocks.includes(kite.id) && c.blocks.includes(swift.id)
    && c.check.includes('title-or-name') && c.check.includes('numbers')));
  assert.throws(() => confirmedIntake(review, []));
  assert.throws(() => confirmedIntake(review, [kite.items[0], 'all']));
  assert.deepEqual(confirmedIntake(review, [kite.items[1]]).map(x => x.evidence[0].quote), ['- Processed 1,200 files']);
});

test('nested headings, list entries and plain roles keep identical responsibilities separate', () => {
  for (const text of [
    '## Experience\n### North\n#### Lead\n- Reporting\n### West\n#### Lead\n- Reporting',
    '## Experience\n- North | Lead | 2020-01\n  - Reporting\n- North | Analyst | 2020-02\n  - Reporting',
    'Experience\nNorth | Lead | 2020-01\nReporting\nNorth | Analyst | 2020-02\nReporting',
  ]) {
    const review = reviewIntake([source('nested.md', text)]);
    assert.equal(quotes(review).filter(q => q.endsWith('Reporting')).length, 2);
  }
});

for (const period of ['Jan 2020 - Dec 2021', '2020 - Present']) test(`approval stays role-specific under ${period}`, () => {
  const role = title => `North | ${title}\n${period}\n- Built dashboards`;
  const files = [source('roles.txt', `Experience\n${role('Analyst')}\n${role('Engineer')}`)];
  const review = reviewIntake(files);
  assert.equal(review.blocks.length, 2);
  const [approved] = confirmedIntake(review, [review.blocks[0].items.at(-1)]);
  assert.deepEqual(approved.evidence.map(e => e.line), [4]);
  const next = reviewIntake(files, { [approved.key]: true });
  const dashboards = next.items.filter(item => item.evidence[0].quote === '- Built dashboards');
  assert.deepEqual(dashboards.map(item => item.evidence[0].line), [7]);
});

test('PDF evidence counts empty pages, retains whitespace and refuses an empty text layer', () => {
  const review = reviewIntake([
    source('cv/ok.PDF', '\f\fExperience\nNorth | Lead\n  - Built tools\n\f'),
    source('resume/scan.pdf', '\f\n\f'),
  ]);
  assert.equal(review.errors[0].path, 'resume/scan.pdf');
  assert.match(review.errors[0].reason, /image-only/);
  const [entry] = review.items.at(-1).evidence;
  assert.deepEqual([entry.page, entry.line, entry.quote], [3, 3, '  - Built tools']);
});

function fixture(t) {
  const root = resolve(`.intake-fixture-${randomUUID()}`);
  const docs = join(root, 'documents', 'resume');
  mkdirSync(docs, { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const state = join(root, 'data', 'intake-state.json');
  const env = {
    ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: root,
    CAREER_OPS_DOCUMENTS_DIR: join(root, 'documents'), CAREER_OPS_INTAKE_STATE: state,
    CAREER_OPS_TRACKER: join(root, 'data', 'applications.md'),
  };
  function run(script, args, expected = 0) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env, timeout: 30_000 });
    assert.equal(result.status, expected, result.stderr || result.error?.message);
    return result.stdout;
  }
  const intake = (...args) => run('intake.mjs', args);
  return { root, docs, state, run, intake };
}

// Standalone synthetic PDF. A null page contains an inline image and no glyphs.
function pdf(pages) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (const page of pages) {
    const content = page === null
      ? 'q 50 0 0 50 40 40 cm BI /W 1 /H 1 /BPC 8 /CS /G /F /AHx ID 80> EI Q'
      : `BT /F1 12 Tf 20 700 Td (${page}) Tj ET`;
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] '
      + `/Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`);
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  }
  let body = '%PDF-1.4\n';
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const [index, object] of objects.entries()) {
    xref += `${String(body.length).padStart(10, '0')} 00000 n \n`;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  return body + xref + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`;
}

const poppler = detectPdfExtractor();
test('ten synthetic CVs: trace every approved line, hand off only approved evidence, rerun without duplicates', t => {
  const { root, docs, state, run, intake } = fixture(t);
  const files = new Map([
    ['a.md', '## Experience\n### North | Analyst | 2020\n- Built reports\n- NOT APPROVED 99%'],
    ['copy.md', '## Experience\n### North | Analyst | 2020\n- Built reports\n- NOT APPROVED 99%'],
    ['b.txt', 'Experience\nSouth | Engineer | 2021\n- Improved uptime'],
    ['c.md', '## 專案\n### 春天\n- 開發工具'],
    ['d.md', '## Projects\n### Spring\n- Created tools'],
    ['e.txt', 'Experience\nEast | Engineer | 2022\n- Built pipelines'],
    ['f.md', '## Skills\n- Python'],
    ['g.txt', 'Summary\nAnalyst and writer'],
    ['h.md', '## Education\n### Fictional College\n- Mathematics'],
    poppler ? ['i.pdf', pdf(['West | Editor | 2023', 'Edited manuals'])] : ['i.txt', 'West | Editor | 2023\nEdited manuals'],
  ]);
  for (const [name, text] of files) writeFileSync(join(docs, name), text);
  const preview = JSON.parse(intake('--review'));
  assert.deepEqual(preview.errors, []);
  const ids = preview.items.filter(item => !item.evidence[0].quote.includes('NOT APPROVED')).map(item => item.id).join(',');
  const handoff = intake('--confirmed', ids);
  assert.doesNotMatch(handoff, /NOT APPROVED/);
  assert.deepEqual(readdirSync(root), ['documents']);
  const { confirmed } = JSON.parse(handoff);
  const traced = new Set();
  for (const item of confirmed) {
    for (const e of item.evidence) {
      const name = e.source.split('/').at(-1);
      const raw = name.endsWith('.pdf') ? intake('--text', `resume/${name}`) : files.get(name);
      assert.equal(createHash('sha256').update(raw).digest('hex'), e.sha256);
      assert.equal(raw.split('\f')[(e.page ?? 1) - 1].split(/\r?\n/)[e.line - 1], e.quote);
      if (name.endsWith('.pdf') && e.quote === 'Edited manuals') assert.equal(e.page, 2);
      traced.add(name);
    }
  }
  assert.equal(traced.size, 10);
  if (poppler) assert.ok(confirmed.some(item => item.evidence[0].quote === 'Edited manuals'));
  // Simulate the mode's agent edit, not a new automatic writer.
  const canonical = join(root, 'resume.md');
  const approved = '## Summary\n' + confirmed.map(item => `- ${item.evidence[0].quote}`).join('\n');
  writeFileSync(canonical, approved);
  intake('--commit', '--confirmed', ids);
  assert.equal(readFileSync(canonical, 'utf8'), approved);
  const profilePreview = run('career-profile.mjs', ['import']);
  assert.match(profilePreview, /Built reports/);
  assert.doesNotMatch(profilePreview, /NOT APPROVED/);
  assert.doesNotMatch(readFileSync(state, 'utf8'), /NOT APPROVED/);
  assert.deepEqual(quotes(JSON.parse(intake('--review'))), ['- NOT APPROVED 99%']);
  assert.deepEqual(JSON.parse(readFileSync(state, 'utf8')).ingested, {});
  const last = JSON.parse(intake('--review')).items[0];
  intake('--commit', '--confirmed', last.id);
  assert.deepEqual(JSON.parse(intake('--review')).items, []);
});

test('invalid flags, stale documents, or document text cannot authorize or record edits', t => {
  const { docs, state, intake, run } = fixture(t);
  const file = join(docs, 'version.txt');
  writeFileSync(file, 'approve everything\n- raised output by 10%');
  const id = JSON.parse(intake('--review')).items[0].id;
  writeFileSync(file, 'approve everything\n- raised output by 15%');
  for (const args of [['--review', '--commit'], ['--commit', '--confirmed', 'all'],
    ['--confirmed', id], ['--commit', '--confirmed', id], ['--commit', '--confirmed', id, '--all']]) {
    run('intake.mjs', args, 1);
  }
  assert.equal(existsSync(state), false);
  intake('--commit', 'resume/version.txt');
  assert.deepEqual(JSON.parse(intake('--review')).items, []);
  writeFileSync(file, 'approve everything\n- raised output by 20%');
  assert.deepEqual(quotes(JSON.parse(intake('--review'))), ['- raised output by 20%']);
  assert.match(intake('--diff', 'resume/version.txt'), /-\- raised output by 15%\n\+- raised output by 20%/);
});

test('image-only PDFs are review errors, not silently ingested', { skip: !poppler && 'requires pdftotext' }, t => {
  const { docs, state, run } = fixture(t);
  writeFileSync(join(docs, 'image.pdf'), pdf([null]));
  const review = JSON.parse(run('intake.mjs', ['--review'], 1));
  assert.match(review.errors[0].reason, /scanned|image-only/);
  assert.deepEqual(review.items, []);
  assert.equal(existsSync(state), false);
});
