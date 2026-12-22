import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const root = resolve(`.web-review-${randomUUID()}`);
mkdirSync(root);
after(() => rmSync(root, { recursive: true, force: true }));
process.env.TMPDIR = process.env.TMP = process.env.TEMP = root;
process.env.CAREER_OPS_PROFILE = "";
process.env.CAREER_OPS_TRACKER = "";
process.env.CAREER_OPS_ROOT = root;
process.env.CAREER_OPS_CODE_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const { reviewCv, reviewPdf, reviewPath, parseReview, reviewEnabled } = await import("../../src/lib/cv-review.ts");
const { KNOWN } = await import("../../src/lib/clis.ts");
const cli = { spec: KNOWN.find(spec => spec.id === "claude"), binPath: "unused" };
const options = { planUsage: async () => ({ rows: [{ percent: 12 }] }) };

test("review receives the actual draft, JD and master evidence, never upgrades a missing JD to clear", async () => {
  assert.equal(reviewEnabled(root), false);
  mkdirSync(join(root, "modes"));
  writeFileSync(join(root, "modes", "_custom.md"), "## Custom Workflows\n- Web CV review: on\n");
  assert.equal(reviewEnabled(root), true);
  writeFileSync(join(root, "resume.md"), "Master evidence");
  let count = 0;
  const run = async options => {
    count++;
    assert.equal(options.allowed, "Read");
    assert.match(options.prompt, /Tailored draft/);
    assert.match(options.prompt, /Master evidence/);
    if (count === 1) assert.match(options.prompt, /Job requirements/);
    const { version } = JSON.parse(options.prompt.split("\n").at(-1));
    return { code: 0, signal: null, buf: JSON.stringify({ version, scope: "full", verdict: "clear", notes: "Supported.", issues: [] }) };
  };
  assert.equal((await reviewCv(cli, "Tailored draft", "Job requirements", run, options)).verdict, "clear");
  assert.equal((await reviewCv(cli, "Tailored draft", "", run, options)).verdict, "unavailable");
  assert.equal(count, 1);
});

test("truncated, failed and unfenced reviews do not pass", async () => {
  assert.equal(parseReview('{"verdict":"clear","notes":"ok","extra":').verdict, "unavailable");
  const stopped = async () => ({ code: 1, signal: null, buf: '{"verdict":"clear","notes":"ok"}' });
  assert.equal((await reviewCv(cli, "Draft", "Role", stopped, options)).verdict, "unavailable");
  const unknown = { ...cli, spec: { ...cli.spec, id: "unsupported" } };
  let called = false;
  assert.equal((await reviewCv(unknown, "Draft", "Role", () => { called = true; })).verdict, "unavailable");
  assert.equal(called, false);
});

test("a changed PDF or another report cannot inherit the original review", () => {
  const file = join(root, "draft.pdf");
  writeFileSync(file, "first");
  const first = reviewPath("003", file);
  assert.equal(first, reviewPath("3", file));
  assert.notEqual(first, reviewPath("4", file));
  writeFileSync(file, "second");
  assert.notEqual(first, reviewPath("3", file));
});

test("a missing JD or invalid PDF never receives approval from a separate CLI", async () => {
  writeFileSync(join(root, "resume.md"), "Master evidence");
  const file = join(root, "sample.pdf");
  writeFileSync(file, "sample");
  const review = await reviewPdf(cli, "001", "001", file, "<body><li>Example accomplishment</li></body>");
  assert.equal(review.verdict, "unavailable");
  assert.throws(() => readFileSync(reviewPath("1", file), "utf8"), { code: "ENOENT" });
});

test("a separately launched reviewer sees only a mechanically checked, matching PDF", async t => {
  const { chromium } = await import("playwright").catch(() => ({}));
  if (process.platform === "win32" || !chromium || !existsSync(chromium.executablePath())
    || spawnSync("pdftotext", ["-v"]).status !== 0) return t.skip("Requires Chromium and Poppler");
  const { reviewDirectory, reviewSources, renderForReview } = await import("../../../lib/automation/review-render.mjs");
  mkdirSync(join(root, "modes"), { recursive: true });
  writeFileSync(join(root, "modes", "_custom.md"), "- Web CV review: on\n");
  writeFileSync(join(root, "resume.md"), "Master evidence");
  mkdirSync(join(root, "reports"));
  writeFileSync(join(root, "reports/004-demo-2026-12-17.md"), `# Evaluation: Demo -- Tester
**Score:** 4.5/5
**URL:** https://example.invalid/careers/test
**Legitimacy:** High Confidence

## Job Description (archived verbatim)

Run quality checks on all releases and prepare synthetic fixtures for testing dashboard data and updates.
`);
  const binPath = join(root, "review-fixture");
  writeFileSync(binPath, `#!/usr/bin/env node
const prompt = process.argv[3];
if (prompt === "/usage") console.log(JSON.stringify({ result: "Current session: 10% used" }));
else {
  const { version, paragraphs } = JSON.parse(prompt.split("\\n").at(-1));
  if (paragraphs[0] !== "Master evidence") process.exit(1);
  console.log(JSON.stringify({ version, scope: "full", verdict: "clear", notes: "Supported.", issues: [] }));
}
`, { mode: 0o700 });
  const html = "<html><body><p>Master evidence</p></body></html>";
  const { path } = await renderForReview({ directory: reviewDirectory(root), sources: reviewSources(root), html });
  const review = await reviewPdf({ ...cli, binPath }, "004", "004", path, html);
  assert.equal(review.verdict, "clear", review.notes);
  assert.deepEqual(JSON.parse(readFileSync(reviewPath("4", path), "utf8")), review);
});
