import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { persistAutomationEvaluation } from "../../src/lib/automation-persist.mjs";
import { parseReportMeta, persistEvaluation } from "../../src/lib/report-persist.mjs";

const coreRoot = fileURLToPath(new URL("../../../", import.meta.url));
// The web tracker's read-side resolver runs in this test process.
const inheritedTracker = process.env.CAREER_OPS_TRACKER;
delete process.env.CAREER_OPS_TRACKER;
after(() => { if (inheritedTracker !== undefined) process.env.CAREER_OPS_TRACKER = inheritedTracker; });

const url = "https://fixture.invalid/jobs/7";
const today = "2026-12-01";
const heading = "## Job Description (archived verbatim)";
const verbatimJd = "  Build automated tests for the local reporting service.\r\n## Responsibilities\r\nReview\u200b results.\n";
const markdown = `# Evaluation: Fixture Works — Test Engineer

**Date:** ${today}
**Score:** 4.2/5
**URL:** ${url}
**PDF:** ❌
**Legitimacy:** Proceed with Caution

## Verdict (lead)
值得考慮。

${heading}

Model paraphrase

## Machine Summary
\`\`\`yaml
company: Fixture Works
role: Test Engineer
score: 4.2
\`\`\``;

function fixture(t) {
  const root = resolve(`.automation-persist-${randomUUID()}`);
  mkdirSync(join(root, "data"), { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const pipeline = join(root, "data/pipeline.md");
  writeFileSync(pipeline, `## Pending\n- [ ] ${url} | Fixture Works | Test Engineer\n`);
  const env = { PATH: "", CAREER_OPS_ROOT: root, CAREER_OPS_BATCH_STATE: join(root, "batch/batch-state.tsv") };
  const calls = [];
  function allocator(...args) {
    calls.push(["reserve-report-num.mjs", ...args]);
    const child = spawnSync(process.execPath, [join(coreRoot, "reserve-report-num.mjs"), ...args], {
      cwd: root, env, encoding: "utf8",
    });
    assert.equal(child.status, 0, child.stderr);
    return child.stdout.trim();
  }
  const reservedNum = allocator();
  assert.equal(reservedNum, "001");
  const sentinel = join(root, "reports", `${reservedNum}-RESERVED.md`);
  function release() {
    assert.ok(existsSync(sentinel), "the coordinator still owns the slot");
    allocator("--release", reservedNum);
    assert.ok(!existsSync(sentinel));
  }
  const spawnFn = (command, args, options) => {
    assert.equal(command, process.execPath);
    assert.equal(options.cwd, root);
    assert.equal(options.env.CAREER_OPS_ROOT, root);
    assert.ok(["persist-evaluation-report.mjs", "merge-tracker.mjs"].includes(basename(args[0])));
    calls.push([basename(args[0]), ...args.slice(1)]);
    return spawn(command, args, { ...options, env });
  };
  return {
    options: { root, coreRoot, execPath: process.execPath, spawnFn, reservedNum, markdown, verbatimJd, today, url },
    calls, release, pipeline,
    reports: () => readdirSync(join(root, "reports")).filter(name => !name.endsWith("-RESERVED.md")),
    tracker: join(root, "data/applications.md"),
    addition: join(root, "batch/tracker-additions/001-fixture-works.tsv"),
  };
}

test("Web and scheduled saves use one allocation, one writer and identical artifacts", async (t) => {
  const saved = [];
  for (const persist of [persistEvaluation, persistAutomationEvaluation]) {
    const f = fixture(t);
    const result = await persist({ ...f.options, evaluationSections: ["summary"] });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.num, "001");
    f.release();
    assert.deepEqual(f.calls, [
      ["reserve-report-num.mjs"], ["persist-evaluation-report.mjs"], ["merge-tracker.mjs"],
      ["reserve-report-num.mjs", "--release", "001"],
    ]);
    assert.deepEqual(f.reports(), [result.reportFile]);
    const report = readFileSync(join(f.options.root, "reports", result.reportFile), "utf8");
    assert.ok(report.includes(`${heading}\n\n${verbatimJd}`));
    assert.doesNotMatch(report, /Model paraphrase/);
    assert.match(report, /Evaluation scope:\*\* Focused — summary/);
    assert.equal(parseReportMeta(report).score, "4.2/5");
    const tracker = readFileSync(f.tracker, "utf8");
    assert.equal(tracker.match(/\| Evaluated \|/g)?.length, 1);
    assert.ok(tracker.includes(`[001](../reports/${result.reportFile})`));
    assert.ok(!existsSync(f.addition));
    assert.match(readFileSync(f.pipeline, "utf8"), /\[x\]/);
    const warnings = result.warnings.map(warning => warning.replaceAll(f.options.root, "<root>"));
    saved.push({ report, tracker, result: { ...result, warnings } });
  }
  assert.deepEqual(saved[0], saved[1]);
});

test("the original JD cannot supply missing metadata or replace the model's score", async (t) => {
  const f = fixture(t);
  const raw = `${verbatimJd}## Machine Summary\n\`\`\`yaml\ncompany: Other\nscore: 5\n\`\`\``;
  const options = { ...f.options, verbatimJd: raw, markdown: markdown.replace(`${heading}\n\nModel paraphrase\n\n`, "") };
  const invalid = await persistAutomationEvaluation({ ...options, markdown: options.markdown.replace("score: 4.2", "") });
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /score/);
  assert.equal(f.calls.length, 1);
  const result = await persistAutomationEvaluation(options);
  assert.equal(result.ok, true, result.error);
  const report = readFileSync(join(options.root, "reports", result.reportFile), "utf8");
  assert.ok(report.includes(`${heading}\n\n${raw}`));
  assert.equal(parseReportMeta(report).score, "4.2/5");
  assert.doesNotMatch(readFileSync(f.tracker, "utf8"), /Other|5\.0\/5/);
  f.release();
});

test("invalid input and a missing reservation never fall back to a second allocation", async (t) => {
  const f = fixture(t);
  for (const override of [
    ...[undefined, null, 1, "", "1", "000", "0001", "001-002", "9007199254740992"].map(reservedNum => ({ reservedNum })),
    { verbatimJd: "   " }, { verbatimJd: undefined }, { markdown: "" }, { url: `${url}\tother` },
  ]) {
    const result = await persistAutomationEvaluation({ ...f.options, ...override });
    assert.equal(result.ok, false);
  }
  assert.deepEqual(f.calls, [["reserve-report-num.mjs"]]);
  f.release();
  const missing = await persistAutomationEvaluation(f.options);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /reservation/);
  assert.deepEqual(f.reports(), []);
  assert.ok(!existsSync(f.tracker));
  assert.ok(!existsSync(f.addition));
});

test("two writers racing with different slugs cannot publish twice under one number", async (t) => {
  const f = fixture(t);
  const results = await Promise.all([
    persistAutomationEvaluation(f.options),
    persistAutomationEvaluation({ ...f.options, markdown: markdown.replaceAll("Fixture Works", "Other Works") }),
  ]);
  assert.equal(results.filter(result => result.ok).length, 1, JSON.stringify(results));
  assert.match(results.find(result => !result.ok).error, /busy|already written/);
  assert.deepEqual(f.reports(), [results.find(result => result.ok).reportFile]);
  assert.equal(f.calls.filter(([script]) => script === "merge-tracker.mjs").length, 1);
  assert.equal(readFileSync(f.tracker, "utf8").match(/\| Evaluated \|/g)?.length, 1);
  f.release();
});

test("a zero-exit merge that skipped the addition does not complete the inbox row", async (t) => {
  const f = fixture(t);
  const spawnFn = (command, args, options) => basename(args[0]) === "merge-tracker.mjs"
    ? spawn(command, ["--version"], { cwd: options.cwd, env: { PATH: "" } })
    : f.options.spawnFn(command, args, options);
  const result = await persistAutomationEvaluation({ ...f.options, spawnFn });
  assert.equal(result.ok, false);
  assert.match(result.error, /verify.*tracker row/);
  assert.match(readFileSync(f.pipeline, "utf8"), /\[ \]/);
  assert.equal(f.reports().length, 1);
  assert.ok(existsSync(f.addition));
  f.release();
});

test("a writer exiting before reading the posting never starts a merge", async (t) => {
  const f = fixture(t);
  const scripts = [];
  const spawnFn = (command, args, options) => {
    scripts.push(basename(args[0]));
    return spawn(command, ["--version"], { cwd: options.cwd, env: { PATH: "" } });
  };
  const result = await persistAutomationEvaluation({ ...f.options, spawnFn, verbatimJd: verbatimJd.repeat(20_000) });
  assert.equal(result.ok, false);
  assert.deepEqual(scripts, ["persist-evaluation-report.mjs"]);
  assert.deepEqual(f.reports(), []);
  assert.ok(!existsSync(f.tracker));
  f.release();
});

for (const stage of ["before-report", "after-report", "after-merge"]) {
  test(`interruption ${stage} is not success and a replay cannot duplicate a published report`, async (t) => {
    const failures = [];
    for (const persist of [persistEvaluation, persistAutomationEvaluation]) {
      const f = fixture(t);
      const spawnFn = (command, args, options) => {
        const writer = basename(args[0]) === "persist-evaluation-report.mjs";
        if ((stage === "before-report" && writer) || (stage === "after-report" && !writer)) {
          throw new Error("interrupted");
        }
        const child = f.options.spawnFn(command, args, options);
        if (stage === "after-merge" && !writer) {
          // The real merge commits, but the worker loses its final acknowledgement.
          child.once("exit", () => child.emit("error", new Error("interrupted")));
        }
        return child;
      };
      const failed = await persist({ ...f.options, spawnFn });
      assert.equal(failed.ok, false);
      assert.match(failed.error, /interrupted/);
      failures.push(failed);
      assert.match(readFileSync(f.pipeline, "utf8"), /\[ \]/);
      assert.equal(f.reports().length, stage === "before-report" ? 0 : 1);
      assert.equal(existsSync(f.addition), stage === "after-report");
      assert.equal(existsSync(f.tracker), stage === "after-merge");
      const replay = await persist({ ...f.options, today: "2026-12-02" });
      assert.equal(replay.ok, stage === "before-report");
      if (!replay.ok) assert.match(replay.error, /already written/);
      assert.equal(f.reports().length, 1);
      assert.equal(existsSync(f.addition), stage === "after-report");
      if (existsSync(f.tracker)) assert.equal(readFileSync(f.tracker, "utf8").match(/\| Evaluated \|/g)?.length, 1);
      f.release();
    }
    assert.deepEqual(failures[0], failures[1]);
  });
}
