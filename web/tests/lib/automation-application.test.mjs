import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { authorizeSchedule, configureBudget, readBudget, revokeSchedule } from "../../../lib/automation/budget.mjs";
import { answerQuestions, questionOverview, reusableAnswer } from "../../../lib/automation/questions.mjs";
import { createJob, digest, inputVersion, postingFingerprint, readJob, updateJob } from "../../../lib/automation/state.mjs";
import { toolRequired } from "../../../tests/required-tools.mjs";
import { prepareScheduledApplication } from "../../scripts/automation-application.mjs";
import { runScheduledCv } from "../../scripts/automation-schedule.mjs";
import { readOfferInputs } from "../../scripts/automation-worker.mjs";
import { manualFixture } from "../helpers/automation-continue.mjs";

const planUsage = { rows: [{ percent: 10 }] };
const jd = "Test the fictional reporting service and document deployment checks for the example team. "
  + "Maintain Python services, review planned changes with other engineers and document the release process for new colleagues.";
const pdf = "%PDF-1.7\nSynthetic reviewed CV\n%%EOF";
const employer = "https://fixture.invalid/jobs/1";
const start = "<label>When can you start?<input required></label>";
const notes = "<label>Favorite editor<input required maxlength=18></label>";

async function fixture(t, fields = start + notes) {
  const dataRoot = fs.mkdtempSync(path.resolve(".form-bridge-"));
  const saved = process.env;
  process.env = { ...saved, CAREER_OPS_ROOT: dataRoot, TMPDIR: dataRoot, TMP: dataRoot, TEMP: dataRoot };
  delete process.env.CAREER_OPS_PROFILE;
  delete process.env.CAREER_OPS_TRACKER;
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<form method="post" action="/submit">${fields}
      <label>Resume<input type="file" required></label><button>Submit</button></form>`);
  });
  const browsers = [];
  const launch = chromium.launch.bind(chromium);
  t.mock.method(chromium, "launch", async options => {
    const browser = await launch(options);
    browsers.push(browser);
    return browser;
  });
  t.after(async () => {
    await Promise.all(browsers.map(b => b.close()));
    server.closeAllConnections();
    server.close();
    process.env = saved;
    fs.rmSync(dataRoot, { recursive: true, force: true });
    assert.ok(requests.every(r => r === "GET /form"));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const formUrl = `http://127.0.0.1:${server.address().port}/form`;
  function write(name, value) {
    const file = path.join(dataRoot, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value);
  }
  const report = "reports/019-synthetic-2026-12-17.md";
  const file = "output/019-review.pdf";
  write("config/profile.yml", "start_date: Friday\ntarget_roles:\n  primary: [Engineer]\n");
  write("resume.md", "Fictional test work.");
  write("modes/_profile.md", "Engineering target roles.");
  write("modes/_custom.md", "- Web CV review: on\n");
  write(report, `# Evaluation: Fixture — Engineer\n**Score:** 4.5/5\n**URL:** ${employer}\n`
    + `**Legitimacy:** High Confidence\n\n## Job Description (archived verbatim)\n\n${jd}\n`);
  write("data/applications.md", "| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n"
    + "|---|---|---|---|---|---|---|---|---|---|\n"
    + `| 78 | 2026-12-17 | Fixture | Engineer | 4.5/5 | Evaluated | ✅ | [019](../${report}) | | ${employer} |\n`);
  write(file, pdf);
  write("data/pdf-index.tsv", `19\t${file}\t\ta4\t2026-12-17\tcv\n`);
  const key = { dataRoot, job_id: "test" };
  const inputs = readOfferInputs({ dataRoot, verbatimJd: jd });
  const job = await createJob({ ...key, inputs, report_num: 19, expected: { report, pdf: file },
    fingerprint: postingFingerprint(employer, inputs.jd) });
  const proof = step => ({ report_num: 19, pdf_sha256: digest(pdf), version: inputVersion(step, inputs) });
  await updateJob({ ...key, action: "recover", revision: job.revision, inputs, observations: {
    cv: { ...proof("cv"), render_passed: true },
    review: { ...proof("review"), approved: true, jd: inputs.jd, evidence: inputs.evidence },
  } });
  await configureBudget({ dataRoot, daily_cap: 3 });
  const schedule_id = "fixture";
  await authorizeSchedule({ dataRoot, schedule_id, round_cap: 1, accept_costs: true, steps: ["answer"] });
  const offer = { url: employer, company: "Fixture", title: "Engineer", verbatimJd: jd,
    formUrl: "http://127.0.0.1:1/ignored", questions: [], profile: { start_date: "Sunday" } };
  const state = () => readJob(key);
  const context = { dataRoot, job: { id: schedule_id }, roundId: "round", isCurrent: () => true, assertReady() {} };
  const services = { rehearsalServer: server, checkEmployer: url =>
    ({ url, jd, formUrl, result: "active", complete: true, sameRole: true }) };
  const run = () => prepareScheduledApplication({ ...key, state: state(), offer, source: "scheduled",
    schedule_id, round_id: context.roundId, billing: "subscription", planUsage, ...context }, services);
  return { dataRoot, state, context, offer, services, run, requests, browsers, write,
    change: html => { fields = html; } };
}

test("answer-only recovery routes to the production callback, not a CV or evaluation", async t => {
  const f = await fixture(t);
  const result = await runScheduledCv(f.context, {
    offer: f.offer, job_id: "test", readPlanUsage: () => planUsage,
    runCv: request => request.prepareApplication({ ...request, state: f.state(),
      offer: { ...request.offer, verbatimJd: "Different role" } }),
  });
  assert.equal(result.reason, "posting_mismatch");
  assert.equal(f.state().next, "read_form");
  assert.deepEqual(readBudget(f).calls, []);
});

test("answered questions reopen manually with two employer checks and no schedule, draft or submission", async t => {
  const f = await fixture(t, start);
  const { dataRoot } = f;
  const m = manualFixture(f, f.offer);
  assert.equal(m.row().continuation, null);
  const held = await f.run();
  if (held.reason === "playwright_unavailable" && !toolRequired("browser")) return t.skip("Scoped Chromium unavailable");
  assert.equal(held.status, "needs_input");
  assert.equal(m.row().continuation, null);
  const { revision, groups } = questionOverview(f);
  await answerQuestions({ dataRoot, revision, selected: [groups[0].items[0].id], confirmed: true, answer: "Friday" });
  await revokeSchedule({ dataRoot, schedule_id: "fixture" });
  const request = m.command();
  assert.equal(request.action, "reopen_form");
  await assert.rejects(m.run({ ...request, confirm_reopen: false }), /invalid-action/);
  await assert.rejects(m.run({ ...request, formUrl: "https://example.invalid" }), /invalid-action/);
  const { formUrl } = f.services.checkEmployer(employer);
  const local = { rehearsalServer: f.services.rehearsalServer, formUrl };
  await configureBudget({ dataRoot, paused: true });
  await assert.rejects(m.run(request, local), /not-ready/);
  await configureBudget({ dataRoot, paused: false });
  assert.deepEqual(await m.run(request, local), { ok: true });
  assert.equal(f.state().status, "ready");
  assert.equal(m.row().continuation, null);
  assert.equal(m.probes.filter(step => step === "employer").length, 2);
  assert.deepEqual(readBudget(f).calls, []);
  assert.deepEqual(readBudget(f).schedules, []);
  assert.deepEqual(f.requests, ["GET /form", "GET /form"]);
  const page = f.browsers[1].contexts()[0].pages()[0];
  assert.equal(await page.locator("input:not([type=file])").inputValue(), "Friday");
  await assert.rejects(m.run(request, local), /review-again/);
  const closed = once(f.browsers[1], "disconnected");
  await page.close();
  await closed;
  assert.equal(f.state().next, "read_form");
});

test("scoped discovery collects only unknowns; resume opens a review window until dismissal", async t => {
  const f = await fixture(t);
  const { dataRoot } = f;
  await reusableAnswer({ dataRoot, request: { question: "Earliest start date?", type: "text", hints: [],
    options: null, maxLength: null, action: "save", answer: "Friday", version: "", confirmed: true, scope: "future" } });
  const held = await f.run();
  if (held.reason === "playwright_unavailable" && !toolRequired("browser")) return t.skip("Scoped Chromium unavailable");
  assert.equal(held.status, "needs_input", held.reason);
  assert.equal(f.browsers[0].isConnected(), false);
  const { revision, groups } = questionOverview({ dataRoot });
  assert.deepEqual(groups.map(g => g.question), ["Favorite editor"]);
  assert.equal(groups[0].items[0].maxLength, 18);
  await answerQuestions({ dataRoot, revision, selected: [groups[0].items[0].id], confirmed: true, answer: "Example" });
  f.change(notes + start);
  let review;
  await runScheduledCv(f.context, {
    job_id: "test", offer: f.offer, readPlanUsage: () => planUsage,
    prepareApplication: async request => { review = await prepareScheduledApplication(request, f.services); },
  });
  assert.equal(review?.status, "ready", review?.reason);
  t.after(review.close);
  assert.equal(f.state().verified.form.attachment, digest(pdf));
  const page = f.browsers[1].contexts()[0].pages()[0];
  assert.deepEqual(await page.locator("input:not([type=file])").evaluateAll(nodes => nodes.map(n => n.value)),
    ["Example", "Friday"]);
  assert.deepEqual(review.counts, { submitEvents: 0, submitRequests: 0 });
  await page.close();
  await review.closed;
  assert.equal(f.state().verified.form, undefined);
  assert.equal(f.state().next, "read_form");
  assert.equal(f.browsers[1].isConnected(), false);
  assert.deepEqual(f.requests, ["GET /form", "GET /form"]);
  assert.deepEqual(readBudget(f).calls, []);
});

test("revocation during employer verification prevents discovery and filling", async t => {
  const f = await fixture(t);
  const verify = f.services.checkEmployer;
  f.services.checkEmployer = async url => {
    await revokeSchedule({ dataRoot: f.dataRoot, schedule_id: "fixture" });
    return verify(url);
  };
  assert.equal((await f.run()).reason, "not_authorized");
  assert.equal(f.state().status, "paused");
  assert.deepEqual(f.requests, []);
});

test("the bridge re-reads local source versions rather than reusing the CV snapshot", async t => {
  const f = await fixture(t);
  const verify = f.services.checkEmployer;
  f.services.checkEmployer = url => {
    f.write("resume.md", "Changed fictional test work.");
    return verify(url);
  };
  assert.equal((await f.run()).reason, "inputs_changed");
  assert.equal(f.state().step, "evaluate");
  assert.equal(f.state().verified.review, undefined);
  assert.deepEqual(f.requests, []);
});

test("sensitive fields cannot enter the ledger or trigger a partial fill", async t => {
  const f = await fixture(t, start + "<label>Desired salary<input required></label>");
  const result = await f.run();
  if (result.reason === "playwright_unavailable" && !toolRequired("browser")) return t.skip("Scoped Chromium unavailable");
  assert.equal(result.reason, "sensitive");
  assert.equal(result.status, "needs_input");
  assert.deepEqual(questionOverview(f).groups, []);
  assert.equal(f.browsers[0].isConnected(), false);
  assert.deepEqual(result.counts, { submitEvents: 0, submitRequests: 0 });
});
