import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { authorizeSchedule, configureBudget, finishCall, reserveCall, revokeSchedule } from "../../../lib/automation/budget.mjs";
import { readOverview } from "../../../lib/automation/overview.mjs";
import { claimDueJob, enqueueDueJobs, runScheduledJobs } from "../../scripts/scheduled-jobs-runner.mjs";
import { readScheduledStore } from "../../src/lib/scheduled-jobs-store.mjs";

const id = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const at = "2020-01-01T12:00:00.000Z";
const offer = n => ({ company: "Fixture", title: "Engineer", url: `https://jobs.example.org/${n}` });

async function fixture(t, { engine = "full", grant = id, count = 1, cap = count, daily = 10 } = {}) {
  const dataRoot = fs.mkdtempSync(path.resolve(".schedule-test-"));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  for (const key of ["CAREER_OPS_SCHEDULED_JOBS_PATH", "CAREER_OPS_SCAN_HISTORY"]) {
    const saved = process.env[key];
    delete process.env[key];
    if (saved !== undefined) t.after(() => { process.env[key] = saved; });
  }
  const store = path.join(dataRoot, "data", "scheduled-jobs.json");
  fs.mkdirSync(path.dirname(store));
  fs.writeFileSync(store, JSON.stringify({ jobs: [{
    id, engine, name: "Test", status: "active", startAt: at, createdAt: at, updatedAt: at,
    every: 1, unit: "days", paid: true,
  }] }));
  fs.writeFileSync(path.join(dataRoot, "portals.yml"), "title_filter:\n  positive: [engineer]\n");
  fs.writeFileSync(path.join(dataRoot, "data/pipeline.md"), `## Pending\n- ${offer(99).url}\n`);
  await configureBudget({ dataRoot, daily_cap: daily });
  if (grant) await authorizeSchedule({
    dataRoot, schedule_id: grant, steps: ["evaluate", "cv"], round_cap: cap, accept_costs: true,
  });
  const logs = [], selections = [], calls = [], probes = [];
  const offers = Array.from({ length: count }, (_, i) => ({ ...offer(i), description: "PRIVATE", billing: "metered" }));
  const report = { onboardingNeeded: false, data_root: dataRoot, missing: [], unpersonalized: [] };
  const options = {
    args: [], log: line => logs.push(line),
    spawnDoctor: () => ({ status: 0, stdout: JSON.stringify(report) }),
    spawnScan: () => ({ status: 0, stdout: JSON.stringify({ saved: true, postingsKept: count, offers }) }),
    spawnCli: () => {
      probes.push("auth");
      return { status: 0, stdout: '{"loggedIn":true}' };
    },
    automationServices: {
      selectOffers(request) {
        selections.push(request);
        const { offers, limit } = request;
        return {
          selected: offers.slice(0, limit).map(o => ({ ...o, cleanJd: "PRIVATE verified" })),
          deferred: offers.slice(limit), blocked: [],
        };
      },
      readPlanUsage() {
        probes.push("usage");
        return { rows: [{ percent: probes.length }] };
      },
      runOffer(request) {
        calls.push(request);
        return { ok: true, reason: "completed" };
      },
    },
  };
  return { options, dataRoot, store, report, probes, selections, calls, logs };
}

test("an OS run uses only the saved sweep, the run ID and fresh subscription telemetry", async t => {
  const f = await fixture(t, { cap: 3, daily: 2, count: 4 });
  const result = await runScheduledJobs(f.options);
  const stored = fs.readFileSync(f.store, "utf8");
  const roundId = JSON.parse(stored).runs[0].id;
  assert.equal(f.selections.length, 1);
  const [selection] = f.selections;
  assert.equal(selection.limit, 2);
  assert.equal(selection.roundId, roundId);
  assert.deepEqual(selection.offers.map(o => o.url), [0, 1, 2, 3].map(i => offer(i).url));
  assert.ok(selection.offers.every(o => !("description" in o) && !("billing" in o)));
  assert.equal(f.calls.length, 2);
  for (const request of f.calls) {
    assert.equal(request.dataRoot, f.dataRoot);
    assert.equal(request.source, "scheduled");
    assert.equal(request.billing, "subscription");
    assert.equal(request.schedule_id, id);
    assert.equal(request.round_id, roundId);
    assert.equal(request.offer.cleanJd, "PRIVATE verified");
  }
  assert.notDeepEqual(f.calls[0].planUsage, f.calls[1].planUsage);
  assert.equal(result.automation.completed, 2);
  assert.deepEqual(result.automation.reasons, { daily_limit: 2 });
  assert.equal(readOverview(f).selection.constraint, "daily_limit");
  assert.doesNotMatch(JSON.stringify([result, stored, f.logs]), /PRIVATE|jobs\.example/);
});

test("the overview preserves T04's actual five selections, deferred order and safe exclusions", async t => {
  const f = await fixture(t, { count: 21, cap: 5 });
  const { dataRoot } = f;
  const previous = process.env;
  process.env = { PATH: previous.PATH, HOME: dataRoot, CAREER_OPS_ROOT: dataRoot };
  t.after(() => { process.env = previous; });
  const { selectOffers } = await import("../../../lib/automation/admission.mjs");
  fs.mkdirSync(path.join(dataRoot, "config"));
  fs.writeFileSync(path.join(dataRoot, "config/profile.yml"), "target_roles:\n  primary: [Engineer]\n");
  fs.writeFileSync(path.join(dataRoot, "resume.md"), "PRIVATE Python, Docker.");
  const offers = Array.from({ length: 21 }, (_, i) => ({
    ...offer(String(i).padStart(2, "0")), company: `Fixture ${i}`, description: "PRIVATE",
    match: { score: 99 }, answers: "PRIVATE", id: "PRIVATE",
  }));
  fs.writeFileSync(path.join(dataRoot, "data/scan-history.tsv"),
    `${offers[18].url}\t2025-01-01\tboard\tEngineer\tFixture 18\tadded\n`);
  f.options.spawnScan = () => ({ status: 0, stdout: JSON.stringify({
    saved: true, postingsKept: offers.length, offers: offers.reverse(),
  }) });
  const jd = "PRIVATE Build a dependable service for a fictional organization. Maintain the automated tests and work with peers to investigate failures. Document the release process and design reliable tools for colleagues. Communicate changes to the team.";
  f.options.automationServices.selectOffers = request => selectOffers({
    ...request, verify: ({ url }) => {
      const n = Number(url.split("/").at(-1));
      const skills = n >= 16 ? "Python, Docker, Kubernetes." : n ? "Python, Docker, Kubernetes, Rust." : "";
      return { sameRole: true, verdict: "employer_url", live: n === 20 ? "closed" : "open", employerUrl: url, jd: `${jd} ${skills}` };
    },
  });
  await runScheduledJobs(f.options);
  const { selection, jobs } = readOverview(f);
  assert.deepEqual(jobs, []);
  assert.equal(selection.limit, 5);
  assert.equal(selection.constraint, "round_limit");
  assert.deepEqual(selection.selected.map(o => o.company), [18, 16, 17, 19, 0].map(i => `Fixture ${i}`));
  assert.deepEqual(selection.selected.map(o => o.company), f.calls.map(c => c.offer.company));
  assert.deepEqual(selection.selected[0], {
    title: "Engineer", company: "Fixture 18", score: 80, basis: "skills", firstSeen: "2025-01-01",
  });
  assert.equal(selection.selected[4].basis, "title");
  assert.deepEqual(selection.deferred.map(o => o.company), Array.from({ length: 15 }, (_, i) => `Fixture ${i + 1}`));
  assert.deepEqual(selection.blocked, [{ title: "Engineer", company: "Fixture 20", reason: "closed" }]);
  const file = path.join(dataRoot, "data/automation/.selection.json");
  const body = fs.readFileSync(file, "utf8");
  assert.doesNotMatch(body, /PRIVATE|jobs\.example|Python|Docker|Kubernetes|Rust|fingerprint/);
  assert.deepEqual(JSON.parse(body), selection);
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  fs.writeFileSync(file, "damaged");
  assert.deepEqual(readOverview(f), { jobs: [], reminders: [] });
});

test("a partially successful portal scan uses only receipt URLs with matching added rows", async t => {
  const f = await fixture(t, { engine: "portals" });
  const date = "2025-01-01";
  fs.writeFileSync(path.join(f.dataRoot, "data/scan-history.tsv"), [
    `${offer(0).url}\t${date}\tboard\tEngineer\tFixture\tadded`,
    `${offer(1).url}\t${date}\tboard\tEngineer\tFixture\tskipped_title`,
    `${offer(2).url}\t${date}\tboard\tEngineer\tFixture\tadded`,
  ].join("\n"));
  const scans = [];
  f.options.spawnScan = (_, args) => {
    scans.push(args);
    return { status: 2, stderr: "New offers added: 2", stdout: JSON.stringify({
      version: "careerops.scan.receipt@1", dry_run: false, scanned: 2, failed_boards: [{}],
      date, added: 2, added_urls: [offer(0).url, offer(1).url],
    }) };
  };
  const result = await runScheduledJobs(f.options);
  assert.equal(scans.length, 1);
  assert.ok(scans[0].includes("--json"));
  assert.deepEqual(f.selections[0].offers.map(o => o.url), [offer(0).url]);
  assert.equal(f.calls[0].offer.company, "Fixture");
  assert.deepEqual(result.automation.reasons, { receipt_unavailable: 1 });
});

test("recovering a scheduled claim subtracts distinct evaluations already charged to this round", async t => {
  const f = await fixture(t, { cap: 2, count: 4 });
  const saved = readScheduledStore(f.store);
  enqueueDueJobs(saved, Date.parse(at));
  const { runId } = claimDueJob(saved, Date.parse(at));
  fs.writeFileSync(f.store, JSON.stringify(saved));
  const reservation = await reserveCall({
    dataRoot: f.dataRoot, job_id: "prior", step: "evaluate", attempt_id: "first",
    source: "scheduled", schedule_id: id, round_id: runId, billing: "subscription", planUsage: { rows: [{ percent: 10 }] },
  }, () => {});
  await finishCall({ dataRoot: f.dataRoot, call_id: reservation.call_id, status: "failed" });
  const result = await runScheduledJobs(f.options);
  assert.equal(f.selections[0].limit, 1);
  assert.equal(f.calls[0].round_id, runId);
  assert.equal(result.automation.reasons.round_limit, 3);
});

test("revoke after evaluation prevents both the downstream CV and another evaluation", async t => {
  const f = await fixture(t, { count: 2 });
  let cvs = 0;
  f.options.automationServices.runOffer = async request => {
    f.calls.push(request);
    await revokeSchedule({ dataRoot: f.dataRoot, schedule_id: id });
    return { ok: true, job_id: "first" };
  };
  f.options.automationServices.runCv = () => { cvs++; };
  const result = await runScheduledJobs(f.options);
  assert.equal(f.calls.length, 1);
  assert.equal(cvs, 0);
  assert.equal(result.automation.reasons.not_authorized, 2);
});

for (const mode of ["no grant", "another schedule", "interactive", "manual", "unpersonalized", "no receipt", "paused"]) {
  test(`no paid probes or selection for ${mode}`, async t => {
    const f = await fixture(t, { grant: mode === "no grant" ? null : mode === "another schedule" ? other : id });
    if (mode === "interactive") f.options.args = ["--interactive"];
    if (mode === "manual") f.options.args = ["--job", id];
    if (mode === "unpersonalized") f.report.unpersonalized.push({ path: "modes/_profile.md", impact: "default" });
    if (mode === "no receipt") f.options.spawnScan = () => ({ status: 0, stdout: '{"postingsKept":1}' });
    if (mode === "paused") await configureBudget({ dataRoot: f.dataRoot, paused: true });
    const result = await runScheduledJobs(f.options);
    assert.equal(result.rolesFound, 1);
    assert.deepEqual(f.probes, []);
    assert.deepEqual(f.selections, []);
    assert.deepEqual(f.calls, []);
  });
}

for (const reason of ["not_authorized", "plan_unknown", "plan_exhausted", "schedule_changed", "setup_changed"]) {
  test(`stops selected work on ${reason} without undoing the scan`, async t => {
    const f = await fixture(t, { count: 3 });
    f.options.automationServices.readPlanUsage = async () => {
      if (reason === "not_authorized") await revokeSchedule({ dataRoot: f.dataRoot, schedule_id: id });
      if (reason === "plan_unknown") throw new Error("PRIVATE");
      if (reason === "schedule_changed") {
        const value = JSON.parse(fs.readFileSync(f.store, "utf8"));
        value.jobs[0].status = "paused";
        fs.writeFileSync(f.store, JSON.stringify(value));
      }
      return { rows: [{ percent: reason === "plan_exhausted" ? 100 : 3 }] };
    };
    if (reason === "setup_changed") {
      const select = f.options.automationServices.selectOffers;
      f.options.automationServices.selectOffers = request => {
        f.report.onboardingNeeded = true;
        return select(request);
      };
    }
    const result = await runScheduledJobs(f.options);
    assert.deepEqual(f.calls, []);
    assert.deepEqual(result.automation.reasons, { [reason]: 3 });
    assert.equal(JSON.parse(fs.readFileSync(f.store, "utf8")).runs[0].state, "success");
    assert.doesNotMatch(f.logs.join(""), /PRIVATE/);
  });
}

test("admission and worker failures have bounded, non-posting reason counts", async t => {
  const f = await fixture(t, { count: 8, cap: 5 });
  const services = f.options.automationServices;
  const select = services.selectOffers;
  services.selectOffers = request => {
    const selection = select(request);
    selection.blocked.push({ ...selection.deferred.pop(), reason: "pending" });
    selection.blocked.push({ ...selection.deferred.pop(), reason: "PRIVATE" });
    return selection;
  };
  services.runOffer = request => {
    f.calls.push(request);
    if (f.calls.length === 1) throw new Error("PRIVATE");
    return { ok: false, reason: "PRIVATE" };
  };
  const result = await runScheduledJobs(f.options);
  assert.equal(f.calls.length, 3);
  assert.deepEqual(result.automation.reasons, {
    pending: 1, unconfirmed: 1, round_limit: 1, worker_failed: 3, failure_limit: 2,
  });
  const { selection } = readOverview(f);
  assert.equal(selection.selected.length, 5);
  assert.deepEqual(selection.blocked.map(o => o.reason), ["pending", "unconfirmed"]);
  assert.doesNotMatch(JSON.stringify(selection), /PRIVATE|jobs\.example/);
  assert.doesNotMatch(f.logs.join(""), /PRIVATE|jobs\.example/);
});
