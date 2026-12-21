import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { authorizeSchedule, configureBudget, readBudget, revokeSchedule } from "../../../lib/automation/budget.mjs";
import { cancelWork } from "../../../lib/automation/claims.mjs";
import { digest, listJobs, updateJob } from "../../../lib/automation/state.mjs";
import { inspectArtifacts } from "../../../lib/automation/recovery.mjs";
import { runOffer } from "../../scripts/automation-worker.mjs";
import { runCv } from "../../scripts/automation-cv.mjs";
import { runScheduledAutomation, runScheduledCv } from "../../scripts/automation-schedule.mjs";
import { verifyClaudeArgs } from "../../src/lib/claude-invocation.mjs";
import { manualFixture } from "../helpers/automation-continue.mjs";

const job = { engine: "full", id: "fixture" };
const url = "https://fixture.invalid/jobs/1";
const jd = "Build and test a local reporting service for the fictional Test Works team. Monitor deployment status. "
  + "Maintain Python services, review planned changes with other engineers and document the release process for new colleagues.";
const offer = { url, company: "Test Works", title: "Engineer", verbatimJd: jd, cleanJd: jd };
const facts = ["Fictional Applicant", "Supported dashboard tests.", "Supported release testing."];
const claim = line => ({ source: "resume.md", line, text: facts[line - 1] });
const all = ["evaluate", "cv", "review", "revise", "answer"];

async function setup(t, { score = 4.5, steps = all, enabled = true, revise = false, cap = 8, originalUrl } = {}) {
  const dataRoot = fs.mkdtempSync(path.resolve(".scheduled-cv-"));
  const file = name => path.join(dataRoot, name);
  const read = name => fs.readFileSync(file(name), "utf8");
  const saved = process.env;
  process.env = { HOME: dataRoot, TMPDIR: dataRoot, TMP: dataRoot, TEMP: dataRoot, PATH: "",
    CAREER_OPS_ROOT: dataRoot, CAREER_OPS_BATCH_STATE: file("batch/batch-state.tsv") };
  t.after(() => { process.env = saved; fs.rmSync(dataRoot, { recursive: true, force: true }); });
  for (const dir of ["config", "data", "modes"]) fs.mkdirSync(file(dir));
  fs.writeFileSync(file("resume.md"), facts.join("\n"));
  fs.writeFileSync(file("modes/_profile.md"), "Target engineering roles.");
  fs.writeFileSync(file("modes/_custom.md"), `- Web CV review: ${enabled ? "on" : "off"}\n`);
  fs.writeFileSync(file("config/profile.yml"), "language:\n  output: en\ntarget_roles:\n  primary: [Engineer]\n");
  await configureBudget({ dataRoot, daily_cap: cap });
  const grant = steps => authorizeSchedule({ dataRoot, schedule_id: job.id, round_cap: 1, accept_costs: true, steps });
  await grant(steps);
  const report = `<<report-md>>
# Evaluation: Test Works — Engineer

**Score:** ${score}/5
**URL:** ${url}
**PDF:** pending
**Legitimacy:** Proceed with Caution

## Machine Summary
\`\`\`yaml
company: Test Works
role: Engineer
score: ${score}
\`\`\`
<</report-md>>`;
  const context = { dataRoot, job, rolesFound: 1, roundId: "round", assertReady() {}, isCurrent: () => true,
    receipt: { saved: true, offers: [offer], postingsKept: 1 } };
  const state = () => listJobs({ dataRoot })[0];
  const charges = () => readBudget({ dataRoot }).calls.map(c => c.step);
  const reportPath = () => file(`reports/${fs.readdirSync(file("reports")).find(f => f.endsWith(".md"))}`);
  const claims = [claim(1), claim(2)];
  const prompts = [], handoffs = [];
  const binPath = file("fake-cli-not-installed");
  function spawnCli(_bin, args, _opts, fencing) {
    verifyClaudeArgs(args, fencing.capabilities);
    prompts.push(args[1]);
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    const text = prompts.length === 1 ? report : `<<cv-json>>\n${JSON.stringify({ claims })}\n<</cv-json>>`;
    queueMicrotask(() => {
      child.stdout.end(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { text } } })
        + "\n" + JSON.stringify({ type: "result", is_error: false, usage: { input_tokens: 2, output_tokens: 3 } }));
      child.stderr.end();
      child.emit("close", 0);
    });
    return child;
  }
  const cvServices = {
    binPath, spawnCli,
    render({ directory, html }) {
      const output = path.join(directory, "cv.pdf");
      const bytes = `%PDF-1.7\n${html}`;
      fs.writeFileSync(output, bytes);
      return { path: output, pdf_sha256: digest(bytes), pages: 1 };
    },
    run({ prompt, step }) {
      const { version, paragraphs } = JSON.parse(prompt.split("\n").at(-1));
      const reject = revise && paragraphs?.[1] === facts[1];
      const response = step === "revise" ? {
        version, edits: [{ paragraph: 2, original: facts[1], replacement: claim(3) }],
      } : { version, scope: "full", notes: "Full review.", verdict: reject ? "revise" : "clear",
        issues: reject ? [{ paragraph: 2, original: facts[1], missingEvidence: "Release history",
          severity: "minor", suggestion: "Use supported release history." }] : [] };
      return { code: 0, buf: JSON.stringify(response) };
    },
  };
  const options = {
    selectOffers: () => ({ selected: [{ ...offer, originalUrl }], blocked: [], deferred: [] }),
    runOffer: request => runOffer({ ...request, binPath, spawnCli }),
    readPlanUsage: () => ({ rows: [{ percent: 5 }] }),
    prepareApplication: request => handoffs.push(request), cvServices,
  };
  const execute = () => runScheduledAutomation(context, options);
  const resume = () => runScheduledCv(context, { ...options, job_id: state().job_id, offer });
  const manual = overrides => runCv({ dataRoot, job_id: state().job_id, offer, source: "manual", billing: "metered",
    manualChoice: true, isCurrent: context.isCurrent, assertReady: context.assertReady, ...overrides }, cvServices);
  const revisit = () => options.runOffer({ dataRoot, offer, source: "manual", billing: "metered" });
  return { dataRoot, file, read, state, reportPath, prompts, charges, claims, handoffs, grant, cvServices,
    execute, resume, manual, revisit };
}

for (const revise of [false, true]) {
  test(`default scheduler approves only the exact ${revise ? "revised" : "initial"} bytes and never re-evaluates`, async t => {
    const f = await setup(t, { revise });
    const summary = await f.execute();
    const state = f.state();
    assert.equal(summary.cvCompleted, 1, JSON.stringify([summary, state?.error, f.charges()]));
    assert.equal(state.next, "read_form");
    assert.equal(f.handoffs.length, 1);
    assert.match(f.prompts[1], /reports\/001-test-works.*claims/s);
    const pdf = f.read(state.expected.pdf);
    const html = f.read(state.expected.pdf.replace(/\.pdf$/, ".html"));
    assert.equal(pdf, `%PDF-1.7\n${html}`);
    assert.equal(html.includes(revise ? facts[2] : facts[1]), true);
    assert.equal(html.includes(revise ? facts[1] : facts[2]), false);
    assert.equal(state.verified.review.pdf_sha256, digest(pdf));
    const report = fs.readFileSync(f.reportPath(), "utf8");
    assert.equal(digest(report), state.verified.evaluate.sha256);
    assert.ok(report.includes(`**PDF:** ${state.expected.pdf}`));
    assert.ok(report.includes(jd));
    assert.match(f.read("data/applications.md"), /✅/);
    assert.equal(inspectArtifacts({ dataRoot: f.dataRoot, state, inputs: state.inputs }).next, "read_form");
    await f.execute();
    assert.deepEqual(f.charges(), ["evaluate", "cv", "review", ...(revise ? ["revise", "review"] : [])]);
    assert.equal(f.handoffs.length, 1);
  });
}

test("CV-only grant leaves an unapproved draft; review alone resumes without a second generation", async t => {
  const f = await setup(t, { steps: ["evaluate", "cv"], score: 4.49 });
  await f.execute();
  assert.equal(f.state().next, "review_cv");
  assert.deepEqual(f.charges(), ["evaluate", "cv"]);
  await f.grant(["review", "answer"]);
  assert.equal((await f.resume()).ok, true);
  assert.deepEqual(f.charges(), ["evaluate", "cv", "review"]);
  assert.ok(f.state().verified.review.approved);
  assert.equal(f.handoffs.length, 0);
});

test("manual continuation rechecks the employer, pays only for missing CV work and cannot be replayed", async t => {
  const originalUrl = "https://www.linkedin.com/jobs/view/1234567890/";
  const f = await setup(t, { steps: ["evaluate"], originalUrl });
  await f.execute();
  fs.writeFileSync(f.file("portals.yml"), "workplace_filter: {allow: [remote], include_unknown: false}\nemployment_type_filter: {allow: [full_time], include_unknown: false}\n");
  fs.writeFileSync(f.file("data/scan-history.tsv"), [originalUrl, "2026-01-01", "test", "Engineer", "Test Works",
    "added", "Remote", ...Array(9).fill(""), "full_time", "Remote", "remote"].join("\t") + "\n");
  const m = manualFixture(f, offer);
  const request = m.command();
  assert.equal(request.action, "continue_cv");
  for (const fields of [{ accept_costs: false }, { source: "manual" }, { schedule_id: "fixture" },
    { offer }, { url }, { billing: "metered" }, { planUsage: {} }, { manualChoice: true }]) {
    await assert.rejects(m.run({ ...request, ...fields }), /invalid-action/);
  }
  assert.deepEqual(m.probes, []);
  await assert.rejects(m.run(request, { spawnCli: () => ({ status: 1 }) }), /setup-required/);
  await assert.rejects(m.run(request, { verify: posting => ({ ...m.services.verify(posting), jd: `${jd} Updated.` }) }),
    /posting-unconfirmed/);
  assert.deepEqual(f.charges(), ["evaluate"]);
  assert.deepEqual(await m.run(request), { ok: true });
  assert.deepEqual(f.charges(), ["evaluate", "cv", "review"]);
  const { calls, schedules } = readBudget(f);
  assert.ok(calls.slice(1).every(c => c.source === "manual" && !c.schedule_id && !c.round_id));
  assert.deepEqual(schedules[0].steps, ["evaluate"]);
  assert.ok(m.probes.filter(step => step === "usage").length >= 2);
  assert.equal(m.row().continuation, null);
  await assert.rejects(m.run(request), /review-again/);
});

test("review-only continuation requires the personal switch, live setup and remaining budget", async t => {
  const f = await setup(t, { enabled: false, cap: 2 });
  await f.execute();
  const m = manualFixture(f, offer);
  const held = m.command();
  assert.equal(held.action, "continue_cv");
  await assert.rejects(m.run(held), /review-disabled/);
  fs.writeFileSync(f.file("modes/_custom.md"), "- Web CV review: on\n");
  await assert.rejects(m.run(held), /cv-stopped/);
  assert.equal(f.state().revision, held.revision);
  await configureBudget({ dataRoot: f.dataRoot, daily_cap: 3 });
  assert.deepEqual(await m.run(held), { ok: true });
  assert.deepEqual(f.charges(), ["evaluate", "cv", "review"]);
});

test("a pause during employer verification invalidates the manual selection", async t => {
  const f = await setup(t, { steps: ["evaluate"] });
  await f.execute();
  const m = manualFixture(f, offer);
  const request = m.command();
  await assert.rejects(m.run(request, { verify: async posting => {
    await updateJob({ dataRoot: f.dataRoot, job_id: request.job_id, revision: request.revision, action: "pause" });
    return m.services.verify(posting);
  } }), /review-again/);
  assert.equal(m.row().continuation, null);
  assert.deepEqual(f.charges(), ["evaluate"]);
});

test("enabling review keeps the draft and requires an explicit manual continuation", async t => {
  const f = await setup(t, { enabled: false });
  await f.execute();
  const held = f.state();
  assert.equal(held.status, "needs_input");
  assert.equal(held.error, "review_disabled");
  fs.writeFileSync(f.file("modes/_custom.md"), "- Web CV review: on\n");
  assert.equal((await f.revisit()).job_id, held.job_id);
  await assert.rejects(updateJob({ dataRoot: f.dataRoot, job_id: held.job_id, revision: held.revision,
    action: "resume" }), /Explicit/);
  assert.equal((await f.manual({ manualChoice: undefined })).reason, "not_authorized");
  assert.equal((await f.manual({ schedule_id: job.id })).reason, "not_authorized");
  assert.deepEqual(f.state(), held);
  assert.equal((await f.manual()).ok, true);
  assert.deepEqual(f.charges(), ["evaluate", "cv", "review"]);
  assert.deepEqual(f.state().verified.cv, held.verified.cv);
  assert.equal(f.state().verified.review.approved, true);
  assert.equal(readBudget({ dataRoot: f.dataRoot }).calls.at(-1).source, "manual");
});

test("the review hold survives restart and a manual choice cannot bypass the daily limit", async t => {
  const f = await setup(t, { cap: 2 });
  await f.execute();
  assert.equal(f.state().error, "review_budget_denied");
  assert.equal((await f.manual()).reason, "daily_limit");
  assert.deepEqual(f.charges(), ["evaluate", "cv"]);
  assert.equal(f.state().next, "review_cv");
  await configureBudget({ dataRoot: f.dataRoot, daily_cap: 3 });
  assert.equal((await f.manual()).ok, true);
  assert.deepEqual(f.charges(), ["evaluate", "cv", "review"]);
});

test("a denied revision holds the original verified draft without losing the paid review", async t => {
  const f = await setup(t, { cap: 3, revise: true });
  await f.execute();
  assert.equal(f.state().error, "review_budget_denied");
  assert.equal(f.state().status, "needs_input");
  assert.equal(f.state().model_pending, null);
  assert.equal(f.state().verified.review, undefined);
  assert.deepEqual(f.charges(), ["evaluate", "cv", "review"]);
  await configureBudget({ dataRoot: f.dataRoot, daily_cap: 6 });
  assert.equal((await f.manual()).ok, true);
  assert.deepEqual(f.charges(), ["evaluate", "cv", "review", "review", "revise", "review"]);
});

test("subscription exhaustion at dispatch records a resumable hold, not a paid review", async t => {
  const f = await setup(t, { steps: ["evaluate", "cv"] });
  await f.execute();
  let reads = 0;
  const denied = await f.manual({ billing: "subscription",
    readPlanUsage: () => ({ rows: [{ percent: ++reads === 1 ? 10 : 100 }] }) });
  assert.equal(denied.reason, "plan_exhausted");
  assert.equal(f.state().error, "review_budget_denied");
  assert.equal(f.state().attempts.at(-1).model, false);
  assert.deepEqual(f.charges(), ["evaluate", "cv"]);
});

for (const edit of ["contact", "cv-facts"]) {
  test(`${edit} invalidates only downstream proofs and replaces the bound CV bundle`, async t => {
    const f = await setup(t, { revise: edit === "contact" });
    await f.execute();
    const old = f.state();
    const report = fs.readFileSync(f.reportPath(), "utf8");
    if (edit === "contact") fs.appendFileSync(f.file("config/profile.yml"), "candidate:\n  phone: '555'\n");
    else fs.writeFileSync(f.file("config/cv-facts.json"), '{"fixture":true}');
    fs.appendFileSync(f.file("data/pdf-index.tsv"), "001\toutput/cover.pdf\t\tletter\t2026-12-02\tcover\n");
    const result = await f.revisit();
    assert.equal(result.job_id, old.job_id);
    assert.equal(result.reason, "duplicate");
    const stale = f.state();
    assert.equal(stale.next, "generate_cv");
    assert.deepEqual(Object.keys(stale.verified), ["evaluate", "track"]);
    assert.deepEqual(stale.verified.evaluate, old.verified.evaluate);
    assert.equal(stale.expected.prior_cv, old.verified.cv.bundle_sha256);
    f.claims[1] = claim(3);
    assert.equal((await f.manual()).ok, true);
    const saved = f.state();
    assert.equal(saved.expected.pdf, old.expected.pdf);
    assert.equal(saved.expected.prior_cv, undefined);
    assert.notEqual(saved.verified.review.version, old.verified.review.version);
    assert.equal(saved.verified.review.pdf_sha256, digest(f.read(saved.expected.pdf)));
    assert.equal(fs.readFileSync(f.reportPath(), "utf8"), report);
    assert.equal(f.read("data/pdf-index.tsv").match(/\tcv\n/g).length, 1);
    assert.match(f.read("data/pdf-index.tsv"), /output\/cover.pdf/);
    assert.deepEqual(f.charges().filter(step => step === "evaluate"), ["evaluate"]);
  });
}

for (const target of ["pdf", "html", "draft", "index", "report"]) {
  test(`a concurrent ${target} edit blocks regeneration and is never overwritten`, async t => {
    const f = await setup(t);
    await f.execute();
    const old = f.state();
    fs.writeFileSync(f.file("config/cv-facts.json"), "{}");
    const file = { pdf: f.file(old.expected.pdf), html: f.file(old.expected.pdf.replace(/\.pdf$/, ".html")),
      draft: f.file(`data/automation/.cv-${old.job_id}.json`), index: f.file("data/pdf-index.tsv"),
      report: f.reportPath() }[target];
    const original = fs.readFileSync(file, "utf8");
    const changed = target === "index" ? original.replace("\tcv\n", "\tcover\n") : `${original}\nStudio edit`;
    const render = f.cvServices.render;
    f.cvServices.render = request => { fs.writeFileSync(file, changed); return render(request); };
    assert.equal((await f.manual()).ok, false);
    assert.equal(fs.readFileSync(file, "utf8"), changed);
    assert.equal(f.state().verified.review, undefined);
    assert.equal(f.state().status, "needs_check");
    assert.deepEqual(f.charges(), ["evaluate", "cv", "review", "cv"]);
  });
}

test("a pending form goes directly to the admitted callback, without the CV CLI or a new review", async t => {
  const f = await setup(t, { steps: ["evaluate", "cv", "review"] });
  await f.execute();
  assert.equal(f.state().next, "read_form");
  assert.equal(f.handoffs.length, 0);
  await f.grant(["answer"]);
  f.cvServices.binPath = undefined;
  assert.equal((await f.resume()).ok, true);
  assert.equal(f.handoffs.length, 1);
  assert.deepEqual(f.charges(), ["evaluate", "cv", "review"]);
});

for (const [name, options, expected] of [
  ["evaluation only", { steps: ["evaluate"] }, ["evaluate"]],
  ["low fit", { score: 3.99 }, ["evaluate"]],
  ["daily cap", { cap: 2 }, ["evaluate", "cv"]],
  ["review disabled", { enabled: false }, ["evaluate", "cv"]],
  ["no answer authorization", { steps: ["evaluate", "cv", "review"] }, ["evaluate", "cv", "review"]],
]) {
  test(`${name} cannot start an unapproved downstream step`, async t => {
    const f = await setup(t, options);
    await f.execute();
    assert.deepEqual(f.charges(), expected);
    assert.equal(f.handoffs.length, 0);
    if (!expected.includes("review")) assert.equal(f.state().verified.review, undefined);
  });
}

test("invented lines fail the evidence gate before rendering and approval", async t => {
  const f = await setup(t);
  f.claims[1].text = "Authored Example Tools.";
  const result = await f.execute();
  assert.equal(result.reasons.unsupported_claim, 1);
  assert.deepEqual(f.charges(), ["evaluate", "cv"]);
  assert.equal(fs.existsSync(f.file("data/pdf-index.tsv")), false);
  assert.equal(f.state().status, "needs_check");
});

test("a failed strict render does not publish or buy a review", async t => {
  const f = await setup(t);
  f.cvServices.render = () => { throw new Error("fixture clipping"); };
  const result = await f.execute();
  assert.equal(result.reasons.mechanical_check_failed, 1);
  assert.deepEqual(f.charges(), ["evaluate", "cv"]);
  assert.equal(fs.existsSync(f.file(f.state().expected.pdf)), false);
  assert.equal(f.state().status, "needs_check");
  assert.match(fs.readFileSync(f.reportPath(), "utf8"), /\*\*PDF:\*\* pending/);
});

test("the CV header proof cannot bless an unrelated report change", async t => {
  const f = await setup(t, { enabled: false });
  let running;
  const render = f.cvServices.render;
  f.cvServices.render = request => {
    running = f.state();
    return render(request);
  };
  await f.execute();
  const saved = f.state();
  const inspect = () => inspectArtifacts({ dataRoot: f.dataRoot, state: running, inputs: running.inputs,
    observations: { cv: { ...saved.verified.cv, original_pdf_line: "**PDF:** pending" } } });
  assert.equal(inspect().next, "review_cv");
  const report = fs.readFileSync(f.reportPath(), "utf8");
  fs.writeFileSync(f.reportPath(), report.replace("Proceed with Caution", "Suspicious"));
  assert.equal(inspect().error, "report_changed");
  assert.equal(inspect().verified.evaluate.sha256, running.verified.evaluate.sha256);
  assert.equal(inspect().verified.cv, undefined);
});

for (const change of ["report", "pdf", "html", "cancelled", "revoked"]) {
  test(`a ${change} change during review cannot authorize preparation`, async t => {
    const f = await setup(t, { revise: change === "revoked" });
    const run = f.cvServices.run;
    f.cvServices.run = async request => {
      const pdf = f.file(f.state().expected.pdf);
      if (change === "report") fs.appendFileSync(f.reportPath(), "\nUnrelated text.");
      if (change === "pdf") fs.appendFileSync(pdf, "Other bytes");
      if (change === "html") fs.appendFileSync(pdf.replace(/\.pdf$/, ".html"), "Studio edit");
      if (change === "cancelled") await cancelWork({ dataRoot: f.dataRoot, ...f.state() });
      if (change === "revoked") await revokeSchedule({ dataRoot: f.dataRoot, schedule_id: job.id });
      return run(request);
    };
    await f.execute();
    assert.deepEqual(f.charges(), ["evaluate", "cv", "review"]);
    assert.equal(f.handoffs.length, 0);
    assert.equal(f.state().verified.review, undefined);
    assert.notEqual(f.state().status, "running");
  });
}
