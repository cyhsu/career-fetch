import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { startWebRun, startAutomationJob } from "../../src/lib/automation-execution.mjs";
import { parseClaudeEvent } from "../../src/lib/run-cli-support.mjs";
import { verifyClaudeArgs } from "../../src/lib/claude-invocation.mjs";

const codeRoot = fileURLToPath(new URL("../../../", import.meta.url));
for (const key of Object.keys(process.env).filter((key) => key.startsWith("CAREER_OPS_"))) {
  const saved = process.env[key];
  delete process.env[key];
  after(() => { process.env[key] = saved; });
}
const today = "2026-12-01";
const input = "https://fixture.invalid/jobs/1";
const verbatimJd = "Build and test a local reporting service for the fictional Test Works team.\u200b";
const achievement = "Managed 789 imaginary unicorns";
const report = `<<report-md>>
# Evaluation: Test Works — Engineer

**Date:** ${today}
**Score:** 4.3/5
**URL:** ${input}
**PDF:** ❌
**Legitimacy:** Proceed with Caution

## Verdict
適合。

## Machine Summary
\`\`\`yaml
company: Test Works
role: Engineer
score: 4.3
\`\`\`
<</report-md>>`;

function fixture(t, { borrowed = true } = {}) {
  const root = fs.mkdtempSync(path.resolve(".execution-"));
  let reservedNum;
  t.after(() => {
    try { if (reservedNum) allocator("--release", reservedNum); }
    finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  for (const dir of ["config", "modes", "data"]) fs.mkdirSync(path.join(root, dir));
  fs.writeFileSync(path.join(root, "resume.md"), "# Fictional candidate");
  fs.writeFileSync(path.join(root, "config/profile.yml"), "language:\n  output: zh-TW\n  modes_dir: modes/de\n");
  fs.writeFileSync(path.join(root, "modes/_profile.md"), "Prefer test engineering.");
  fs.mkdirSync(path.join(root, ".career-ops-web"));
  fs.writeFileSync(path.join(root, ".career-ops-web/memory.md"), "Legacy preference.");
  fs.writeFileSync(path.join(root, "modes/_custom.md"), `Use short sentences.\n- ${achievement}.\n帶隊五人\nI led 5`);
  const env = { CAREER_OPS_ROOT: root, CAREER_OPS_BATCH_STATE: path.join(root, "batch/batch-state.tsv"), PATH: "" };
  const allocator = (...args) => execFileSync(process.execPath, [path.join(codeRoot, "reserve-report-num.mjs"), ...args],
    { cwd: root, env, encoding: "utf8" }).trim();
  if (borrowed) {
    reservedNum = allocator();
    assert.equal(reservedNum, "001");
  }
  const run = {
    root, codeRoot, today, kind: "evaluate", input, verbatimJd, reservedNum,
    spec: { id: "claude", parseEvent: parseClaudeEvent }, binPath: "/fixture/never-run",
  };
  const scripts = [], prompts = [];
  let worker;
  let started = Promise.withResolvers();
  const services = {
    spawnFn(bin, args, options) {
      assert.equal(bin, process.execPath);
      const script = path.basename(args[0]);
      scripts.push(script);
      assert.ok(["persist-evaluation-report.mjs", "merge-tracker.mjs"].includes(script)
        || (!borrowed && script === "reserve-report-num.mjs"));
      return spawn(bin, args, { ...options, env });
    },
    spawnCli(bin, args, options, fencing) {
      assert.equal(options.cwd, root);
      assert.equal(fencing.capabilities.writes, false);
      verifyClaudeArgs(args, fencing.capabilities);
      prompts.push(args[1]);
      worker = new EventEmitter();
      worker.stdout = new PassThrough();
      worker.stderr = new PassThrough();
      worker.kill = () => { worker.killed = true; };
      started.resolve(worker);
      return worker;
    },
  };
  function answer(text, code = 0, is_error = false) {
    started = Promise.withResolvers();
    const delta = JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { text } } });
    const usage = JSON.stringify({ type: "result", usage: { input_tokens: 4, output_tokens: 7 }, total_cost_usd: 0.01, is_error });
    worker.stdout.end(`${delta}\n${usage}`);
    worker.stderr.end();
    worker.emit("close", code);
  }
  return { run, services, get started() { return started.promise; }, scripts, prompts, answer };
}

test("Web and a disconnected scheduled observer get identical results with one writer and one borrowed number", async (t) => {
  const results = [];
  for (const scheduled of [false, true]) {
    const { run, services, started, answer, prompts, scripts } = fixture(t);
    const job = scheduled ? await startAutomationJob(run, services)
      : await startWebRun(run, services, new AbortController().signal, () => {});
    const unsubscribe = job.subscribe?.(() => {});
    await started;
    unsubscribe?.();
    answer(report);
    const state = await job.done;
    if (scheduled) {
      assert.equal(state.status, "completed", state.result?.msg);
      job.subscribe((snapshot) => { results.push(snapshot.result); });
      assert.deepEqual(results.pop(), state.result);
    }
    const result = scheduled ? state.result : state;
    assert.deepEqual(result, { type: "done", tokens: 11, costUsd: 0.01, reportN: 1 });
    assert.deepEqual(scripts, ["persist-evaluation-report.mjs", "merge-tracker.mjs"]);
    assert.equal(prompts.length, 1);
    assert.match(prompts[0], /Prefer test engineering[\s\S]*Legacy preference[\s\S]*NEVER evidence[\s\S]*Use short sentences[\s\S]*Write all human-facing output in "zh-TW"/);
    assert.doesNotMatch(prompts[0], /unicorns|帶隊五人|I led 5/);
    assert.match(prompts[0], /modes\/de\/_shared\.md/);
    assert.doesNotMatch(prompts[0], /\u200b/);
    const markdown = fs.readFileSync(path.join(run.root, "reports/001-test-works-2026-12-01.md"), "utf8");
    const tracker = fs.readFileSync(path.join(run.root, "data/applications.md"), "utf8");
    assert.ok(markdown.includes(verbatimJd));
    assert.ok(!markdown.includes(achievement));
    assert.equal(tracker.match(/\| Evaluated \|/g)?.length, 1);
    results.push({ markdown, tracker, result, prompts });
  }
  assert.deepEqual(results[0], results[1]);
});

test("a prefetch miss lets Web save the worker's report but cannot satisfy scheduled archival", async (t) => {
  const prefetch = async () => ({ text: null, closedEvidence: null });
  const web = fixture(t, { borrowed: false });
  const run = await startWebRun({ ...web.run, verbatimJd: undefined }, { ...web.services, prefetch },
    new AbortController().signal, () => {});
  web.answer(report);
  assert.deepEqual(await run.done, { type: "done", tokens: 11, costUsd: 0.01, reportN: 1 });
  assert.deepEqual(web.scripts, ["reserve-report-num.mjs", "persist-evaluation-report.mjs", "merge-tracker.mjs", "reserve-report-num.mjs"]);

  const scheduled = fixture(t);
  const job = await startAutomationJob({ ...scheduled.run, verbatimJd: undefined }, { ...scheduled.services, prefetch });
  const state = await job.done;
  assert.equal(state.status, "failed");
  assert.match(state.result.msg, /original job description is required for archival/);
  assert.deepEqual(scheduled.prompts, []);
  assert.deepEqual(scheduled.scripts, []);
});

test("Web cannot promote a prefetch into employer verification with request fields", async t => {
  const { run, services, prompts, answer } = fixture(t, { borrowed: false });
  const web = await startWebRun({ ...run, employerConfirmed: true, cleanJd: verbatimJd.replace("\u200b", "") },
    services, new AbortController().signal, () => {});
  answer("Stopped.", 1);
  assert.equal((await web.done).type, "error");
  assert.match(prompts[0], /Verification: unconfirmed \(batch mode\)/);
  assert.doesNotMatch(prompts[0], /confirmed at employer/);
});

test("cancellation waits for child close and suppresses even a clean late answer", async (t) => {
  const f = fixture(t);
  const job = await startAutomationJob(f.run, f.services);
  const child = await f.started;
  assert.ok(job.cancel());
  assert.ok(child.killed);
  assert.equal(job.cancel(), false);
  const states = [];
  job.subscribe(({ status }) => states.push(status));
  assert.deepEqual(states, ["cancelling"]);
  f.answer(report);
  assert.equal((await job.done).status, "cancelled");
  assert.deepEqual(f.scripts, []);
});

test("unattended jobs refuse unsupported grants and invalid reservations before spawning", async (t) => {
  const f = fixture(t);
  for (const override of [{ kind: "fix-portal" }, { kind: "cover" }, { spec: { id: "codex" } }, { reservedNum: "000" }]) {
    const job = await startAutomationJob({ ...f.run, ...override }, f.services);
    assert.equal((await job.done).status, "failed");
  }
  assert.deepEqual(f.prompts, []);
});

test("missing, unclean, failed and style-only answers have matching failure reasons and never persist", async (t) => {
  const f = fixture(t);
  for (const args of [[""], ["<<report-md>>\npartial"], [report, 1], [report, 0, true], [report.replace("適合。", achievement)]]) {
    const web = await startWebRun(f.run, f.services, new AbortController().signal, () => {});
    f.answer(...args);
    const event = await web.done;
    assert.equal(event.type, "error");
    const job = await startAutomationJob(f.run, f.services);
    await f.started;
    f.answer(...args);
    const state = await job.done;
    assert.equal(state.status, "failed");
    assert.deepEqual(state.result, event);
  }
  assert.deepEqual(f.scripts, []);
});
