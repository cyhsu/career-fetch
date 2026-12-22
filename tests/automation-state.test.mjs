import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  createJob, digest, inputDigests, inputVersion, listJobs, postingFingerprint,
  readEvents, readJob, staleSteps, updateJob,
} from '../lib/automation/state.mjs';
import { inspectArtifacts, STEPS } from '../lib/automation/recovery.mjs';
import { trackerTsvLine } from '../lib/tracker-addition.mjs';

delete process.env.CAREER_OPS_TRACKER;
const url = 'https://jobs.example.invalid/postings/3';
const jd = 'Build and maintain deterministic offline fixtures for a fictional example team.';
const raw = {
  resume: 'private-resume-text', profile: 'private-profile', experience: 'role description',
  evidence: 'project', jd, template: 'paper', contact: 'private-contact',
  questions: 'private-question', answers: 'private-answer',
};
const inputs = inputDigests(raw);
const fingerprint = postingFingerprint(url, inputs.jd);
const report = 'reports/017-demo-2026-12-17.md';
const pdf = 'output/017-demo-cv.pdf';
const capture = 'jds/017-demo.txt';
const addition = 'batch/tracker-additions/017-demo.tsv';
const tracker = 'data/applications.md';
const index = 'data/pdf-index.tsv';
const stateFile = 'data/automation/demo.json';
const logFile = 'data/automation/demo.events.jsonl';
const pdfBytes = Buffer.from('%PDF-1.7\nfixture\n%%EOF');
const body = `# Evaluation: Demo — Tester\n**URL:** ${url}\n**Score:** 4.49/5\n**Legitimacy:** High Confidence\n`;
const markdown = `${body}\n## Job Description (archived verbatim)\n\n${jd}\n`;
const tsv = trackerTsvLine({
  num: '017', today: '2026-12-17', company: 'Demo', role: 'Tester', score: '4.49/5',
  reportFile: report.slice(8), notes: '', url,
});
const table = [
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
  '|---|---|---|---|---|---|---|---|---|---|',
  `| 99 | 2026-12-17 | Demo | Tester | 4.49/5 | Evaluated | ❌ | [017](../${report}) | | ${url} |`,
].join('\n');
const manifest = `017\t${pdf}\t\ta4\t2026-12-17\tcv\n`;

function fixture(t) {
  const dataRoot = resolve(`.automation-state-${randomUUID()}`);
  mkdirSync(dataRoot);
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));
  const key = { dataRoot, job_id: 'demo' };
  const write = (name, content) => {
    const path = join(dataRoot, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  const read = () => readJob(key);
  const create = (extra = {}) => createJob({
    ...key, inputs, fingerprint, report_num: 17, expected: { report, pdf, capture }, ...extra,
  });
  const run = (action, extra = {}) => {
    const { revision, attempt_id } = read();
    return updateJob({ ...key, revision, attempt_id, action, inputs, executor: 'worker-1', ...extra });
  };
  const artifacts = () => {
    write(report, markdown);
    write(tracker, table);
    write(pdf, pdfBytes);
    write(index, manifest);
  };
  return { key, write, read, create, run, artifacts };
}

function observations(snapshot = inputs) {
  const proof = step => ({
    report_num: 17, pdf_sha256: digest(pdfBytes), version: inputVersion(step, snapshot),
  });
  return {
    cv: { ...proof('cv'), render_passed: true },
    review: { ...proof('review'), evidence: snapshot.evidence, jd: snapshot.jd, approved: true },
    form: { ...proof('form'), fingerprint, questions: snapshot.questions, answers: snapshot.answers,
      attachment: digest(pdfBytes), session_valid: true, checked: true },
  };
}

test('separate roots, minimal deduplicated audit, no arbitrary transition or stale worker result', async t => {
  const a = fixture(t);
  const b = fixture(t);
  assert.equal(a.read(), null);
  assert.deepEqual(listJobs(a.key), []);
  await a.create();
  await b.create();
  await assert.rejects(a.create(), /already exists/);
  await assert.rejects(a.run('ready'), /Unknown/);
  await assert.rejects(a.run('complete'), /transition/);
  await assert.rejects(a.run('start', { inputs: { ...inputs, jd: digest('new') } }), /Stale/);
  const running = await a.run('start');
  assert.equal(running.status, 'running');
  assert.equal(running.attempts[0].model, true);
  await assert.rejects(a.run('complete', { attempt_id: 'stale' }), /Stale/);
  await assert.rejects(a.run('fail', { error: raw.answers }), /failure code/);
  await assert.rejects(a.run('complete', { usage: { tokens: -1, cost_usd: 0 } }), /Invalid/);
  const log = join(a.key.dataRoot, logFile);
  const text = readFileSync(log, 'utf8');
  appendFileSync(log, text);
  assert.equal(readEvents(a.key).length, 2);
  assert.deepEqual(Object.keys(JSON.parse(text.split('\n')[1])).sort(),
    ['attempt_id', 'job_id', 'reason', 'revision', 'schema_version']);
  assert.doesNotMatch(text, /private-|worker-|demo-cv|https:/);
  assert.doesNotMatch(readFileSync(join(a.key.dataRoot, stateFile), 'utf8'), /private-|https:/);
  assert.equal(b.read().status, 'queued');
  assert.deepEqual(listJobs(a.key), [running]);
  const cancelled = await a.run('cancel');
  assert.deepEqual(await a.run('cancel'), cancelled);
  await assert.rejects(a.run('recover'), /Cancelled/);
});

test('corruption, stale schema and path aliases never create a replacement job', async t => {
  const { key, write, create, read } = fixture(t);
  await assert.rejects(create({ job_id: '../job' }), /job_id/);
  await assert.rejects(create({ expected: { pdf: 'output/../wrong.pdf' } }), /Invalid/);
  await assert.rejects(create({ expected: { report: 'reports/018-demo-2026-12-17.md' } }), /Invalid/);
  const state = await create();
  for (const content of ['{', '{"schema_version":0}', JSON.stringify({ ...state, revision: -1 })]) {
    write(stateFile, content);
    assert.throws(read, /Corrupt|Unsupported/);
    await assert.rejects(create(), /Corrupt|Unsupported/);
    assert.equal(readFileSync(join(key.dataRoot, stateFile), 'utf8'), content);
  }
  if (process.platform !== 'win32') {
    const other = fixture(t);
    symlinkSync(join(key.dataRoot, 'data'), join(other.key.dataRoot, 'data'));
    await assert.rejects(other.create(), /Unsafe/);
  }
});

test('unknown model outcome is not retried; a verified report recovers without another evaluation', async t => {
  const { create, run, read, write, key } = fixture(t);
  await create();
  await run('start');
  for (let i = 0; i < 2; i++) {
    assert.equal((await run('recover')).error, 'outcome_unknown');
    await assert.rejects(run('start'), /transition/);
  }
  write(report, markdown);
  assert.equal((await run('recover')).next, 'rebuild_addition');
  write(addition, tsv);
  assert.equal((await run('recover')).next, 'merge_tracker');
  await run('start');
  rmSync(join(key.dataRoot, addition));
  write(tracker, table);
  const merged = await run('recover');
  assert.equal(merged.next, 'generate_cv');
  assert.equal(merged.verified.track.tracker_num, 99);
  assert.equal(merged.verified.evaluate.score, 4.49);
  assert.equal(read().attempts.filter(a => a.model).length, 1);
});

test('evaluation requires unique identity, strict score and verbatim embedded or independent archive', async t => {
  const { create, write, key } = fixture(t);
  const state = await create();
  const inspect = () => inspectArtifacts({ ...key, state, inputs });
  for (const content of [
    markdown.replace(url, `${url}0`), markdown.replace('4.49', '5.1'),
    markdown.replace('4.49/5', '4.49/10'), markdown.replace('4.49/5', 'unknown'),
    markdown.replace(jd, 'stub'), markdown.replace(jd, jd + ' Mismatch'), body,
    `${markdown}\n## Machine Summary\n\`\`\`yaml\nscore: 4.5\n\`\`\`\n`,
  ]) {
    write(report, content);
    assert.equal(inspect().status, 'needs_check');
  }
  write(report, body);
  write(capture, jd);
  assert.equal(inspect().next, 'rebuild_addition');
  write(addition, tsv.replace(url, `${url}0`));
  assert.equal(inspect().status, 'needs_check');
  write(tracker, table.replace(url, `${url}0`));
  assert.equal(inspect().status, 'needs_check');
  write(tracker, table.replace('[017]', '[099]'));
  assert.equal(inspect().status, 'needs_check');
  write(tracker, table.replace(url, `${url}?utm_medium=board`));
  assert.equal(inspect().next, 'generate_cv');
  write(tracker, table.replace(url, `${url}?gh_jid=123`));
  assert.equal(inspect().status, 'needs_check');
  write(tracker, table);
  assert.equal(inspect().next, 'generate_cv');
  write('reports/017-copy-2026-12-17.md', markdown);
  assert.equal(inspect().status, 'needs_check');
});

test('repair index without regenerating; approval and fresh session gate readiness', async t => {
  const { create, run, write, artifacts, key } = fixture(t);
  await create();
  await run('start');
  artifacts();
  rmSync(join(key.dataRoot, index));
  const usage = { tokens: 43, cost_usd: null };
  const proof = observations();
  const rendered = await run('complete', { observations: { cv: proof.cv }, usage });
  assert.equal(rendered.next, 'repair_index');
  assert.deepEqual(rendered.attempts[0].usage, usage);
  assert.ok(rendered.attempts[0].finished_at);
  assert.equal((await run('start')).attempts.at(-1).model, false);
  write(index, manifest);
  assert.equal((await run('complete')).next, 'review_cv');
  await run('start');
  const reviewed = await run('complete', { observations: { review: proof.review } });
  assert.equal(reviewed.next, 'read_form');
  await run('start');
  assert.equal((await run('complete', { observations: { form: proof.form } })).status, 'ready');
  assert.equal((await run('recover')).next, 'read_form');
  assert.equal((await run('recover', { observations: proof })).status, 'ready');
  write(pdf, Buffer.from('%PDF-other'));
  assert.equal((await run('recover', { observations: proof })).error, 'render_unverified');
});

test('wrong index, render, review or form versions never produce ready', async t => {
  const { create, artifacts, key, write } = fixture(t);
  const state = await create();
  artifacts();
  const inspect = obs => inspectArtifacts({ ...key, state, inputs, observations: obs });
  assert.equal(inspect({}).error, 'render_unverified');
  for (const [step, fields] of Object.entries(observations())) {
    for (const key of Object.keys(fields)) {
      const obs = observations();
      obs[step][key] = false;
      assert.notEqual(inspect(obs).status, 'ready', `${step}.${key}`);
    }
  }
  write(index, manifest.replace('demo-cv', 'demo-cover'));
  assert.equal(inspect(observations()).status, 'needs_check');
  write(index, manifest.replace('\tcv\n', '\tcover\n'));
  assert.equal(inspect(observations()).next, 'repair_index');
});

test('each source invalidates only its dependents; no old reservation or approval survives a mismatch', async t => {
  for (const key of Object.keys(raw)) {
    const changed = { ...inputs, [key]: digest('changed') };
    const from = ['contact', 'template'].includes(key) ? 2 : ['questions', 'answers'].includes(key) ? 4 : 0;
    assert.deepEqual(staleSteps(inputs, changed), STEPS.slice(from), key);
  }
  assert.deepEqual(staleSteps(inputs, { ...inputs, unknown: digest('x') }), STEPS);
  const { create, run, artifacts } = fixture(t);
  await create();
  artifacts();
  await run('recover', { observations: observations() });
  const answers = { ...inputs, answers: digest('new answer') };
  const form = await run('invalidate', { inputs: answers });
  assert.equal(form.next, 'read_form');
  assert.ok(form.verified.review);
  assert.equal(form.verified.form, undefined);
  const contact = { ...answers, contact: digest('new phone') };
  const cv = await run('invalidate', { inputs: contact });
  assert.equal(cv.next, 'generate_cv');
  assert.equal(cv.verified.review, undefined);
  const resume = { ...contact, resume: digest('new experience') };
  await assert.rejects(run('invalidate', { inputs: resume }), /reservation/);
  const evaluation = await run('invalidate', { inputs: resume, report_num: 18 });
  assert.equal(evaluation.next, 'evaluate');
  assert.deepEqual(evaluation.verified, {});
});

test('unknown input changes withdraw readiness, and a paused job never resumes implicitly', async t => {
  const { create, run, artifacts } = fixture(t);
  await create();
  artifacts();
  await run('recover', { observations: observations() });
  const changed = await run('invalidate', { inputs: { ...inputs, unknown: digest('unclassified') } });
  assert.equal(changed.status, 'needs_check');
  assert.equal(changed.next, null);
  assert.deepEqual(changed.verified, {});
  await run('invalidate', { inputs: { ...inputs, profile: digest('new profile') }, report_num: 18 });
  await run('pause');
  const paused = await run('invalidate', { inputs, report_num: 19 });
  assert.equal(paused.status, 'paused');
  await assert.rejects(run('start'), /transition/);
});

test('losing a verified report cannot silently authorize another paid attempt', async t => {
  const { create, run, artifacts, key } = fixture(t);
  await create();
  artifacts();
  await run('recover', { observations: observations() });
  rmSync(join(key.dataRoot, report));
  assert.equal((await run('recover')).error, 'report_missing');
  await run('recover', { inputs: { ...inputs, answers: digest('changed') } });
  assert.equal((await run('recover')).status, 'needs_check');
  await assert.rejects(run('start'), /transition/);
});

test('restoring an index keeps approval, but repeated recovery cannot accept a changed score', async t => {
  const { create, run, artifacts, key, write } = fixture(t);
  await create();
  artifacts();
  const proof = { observations: observations() };
  assert.equal((await run('recover', proof)).status, 'ready');
  rmSync(join(key.dataRoot, index));
  assert.equal((await run('recover')).next, 'repair_index');
  await run('recover', { inputs: { ...inputs, answers: digest('another') } });
  assert.equal((await run('recover')).next, 'repair_index');
  await run('start');
  write(index, manifest);
  assert.equal((await run('complete')).next, 'read_form');
  write(report, markdown.replace('4.49', '1.49'));
  for (let i = 0; i < 2; i++) assert.equal((await run('recover', proof)).error, 'report_changed');
  write(report, markdown.replace('High Confidence', 'Changed'));
  assert.equal((await run('recover', proof)).error, 'report_changed');
});

test('replacement report accepts the previous tracker identity but requires its own score', async t => {
  const { create, run, write } = fixture(t);
  await create();
  write(report, markdown);
  write(tracker, table.replaceAll('017', '016'));
  write(addition, tsv.replace('4.49/5', '1/5'));
  assert.equal((await run('recover')).error, 'artifact_unverified');
  write(addition, tsv);
  assert.equal((await run('recover')).next, 'merge_tracker');
  write(addition, tsv.replace('4.49/5', '4.5/5'));
  assert.equal((await run('recover')).next, 'merge_tracker');
});

test('separate processes racing the same revision have exactly one winner', async t => {
  const { create, read, key } = fixture(t);
  await create();
  const script = `
    import { updateJob } from './lib/automation/state.mjs';
    try {
      const [dataRoot] = process.argv.slice(1);
      await updateJob({dataRoot, job_id: 'demo', revision: 1, action: 'pause'});
    } catch (error) {
      if (!error.message.includes('Stale automation revision')) throw error;
      process.exitCode = 2;
    }`;
  const race = async () => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, key.dataRoot]);
    const [code] = await once(child, 'exit');
    return code;
  };
  assert.deepEqual((await Promise.all([race(), race()])).sort(), [0, 2]);
  assert.equal(read().revision, 2);
  assert.equal(readEvents(key).length, 2);
});

test('process exit at each durable write boundary leaves an old or new snapshot; next write repairs audit', async t => {
  const script = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const [root, operation, phase] = process.argv.slice(1);
    const original = fs[operation];
    fs[operation] = (...args) => {
      const hit = operation === 'appendFileSync' ? args[0].endsWith('demo.events.jsonl')
        : operation === 'renameSync' ? args[1].endsWith('demo.json')
        : typeof args[0] === 'string' && args[0].endsWith('.tmp');
      if (hit && phase === 'before') process.kill(process.pid, 'SIGKILL');
      const result = original(...args);
      if (hit) process.kill(process.pid, 'SIGKILL');
      return result;
    };
    syncBuiltinESMExports();
    const { updateJob } = await import('./lib/automation/state.mjs');
    await updateJob({dataRoot: root, job_id: 'demo', revision: 1, action: 'pause'});`;
  for (const operation of ['writeFileSync', 'renameSync', 'appendFileSync']) {
    for (const phase of ['before', 'after']) {
      const { create, read, run, key } = fixture(t);
      const old = await create();
      const child = spawnSync(process.execPath,
        ['--input-type=module', '-e', script, key.dataRoot, operation, phase], { encoding: 'utf8' });
      assert.equal(child.signal, 'SIGKILL', child.stderr);
      const committed = operation === 'appendFileSync' || (operation === 'renameSync' && phase === 'after');
      if (committed) assert.equal(read().status, 'paused');
      else assert.deepEqual(read(), old);
      await run(committed ? 'resume' : 'pause');
      assert.deepEqual(readEvents(key).map(e => e.revision), committed ? [1, 2, 3] : [1, 2]);
    }
  }
});
