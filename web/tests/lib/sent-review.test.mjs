import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const event = {
  kind: "sent", id: "fixture-message", at: "2024-07-16T01:00:00Z", address: "jobs@fixture.example",
  subject: "Fictional Works — Backend Engineer", text: "Checking in about the team. " + "a".repeat(500) + "private tail",
};
const header = "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n";
const row = (num, role, status = "Applied", notes = "") =>
  `| ${num} | 2024-07-01 | Fictional Works | ${role} | 4/5 | ${status} | - | - | ${notes} |\n`;
const backend = row(2, "Backend Engineer", "Applied", "jobs@fixture.example; applied 2024-07-12");
const frontend = row(7, "Frontend Engineer", "Interview");

async function fixture(t, rows = backend, events = [event]) {
  const root = resolve(`.sent-review-${randomUUID()}`);
  const tracker = join(root, "external", "selected.md");
  const log = join(root, "external", "history.md");
  const profile = join(root, "profile.yml");
  mkdirSync(join(root, "external"), { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [key, value] of Object.entries({
    CAREER_OPS_CODE_ROOT: fileURLToPath(new URL("../../../", import.meta.url)),
    CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: root, CAREER_OPS_TRACKER: tracker,
    CAREER_OPS_FOLLOWUPS: log, CAREER_OPS_PROFILE: profile, CAREER_OPS_REPLY_CANDIDATES: join(root, "pasted.json"),
    TZ: "America/Los_Angeles", TMPDIR: root, TMP: root, TEMP: root,
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  writeFileSync(tracker, header + rows);
  const { trackingAction } = await import("../../../lib/tracking.mjs");
  const { GET, POST } = await import("../../src/app/api/followups/sent/route.ts");
  const sync = records => trackingAction({
    root, action: "sync", now: new Date("2024-07-16T12:00:00Z"), readProvider: async () => records,
  });
  await trackingAction({ root, action: "configure", settings: { provider: "google", account: "user@example.test", daily: null } });
  await sync(events);
  const items = async () => {
    const response = await GET();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return (await response.json()).items;
  };
  const post = body => POST(new Request("http://fixture.invalid/api/followups/sent", {
    method: "POST", body: JSON.stringify(body),
  }));
  return { root, log, tracker, profile, items, sync, post, GET };
}

test("one explicit choice, one locked append, no tracker edit or replay onto another role", async t => {
  const { tracker, log, items, post } = await fixture(t, backend + frontend, [
    event, event, { ...event, kind: "inbox" }, { ...event, kind: "calendar", at: "2024-07-17T01:00:00Z" },
    { ...event, id: "role-only", subject: "Backend Engineer", address: "someone@elsewhere.test" },
  ]);
  const previews = await items();
  assert.equal(previews.length, 1);
  const [{ id, suggestedNum, choices }] = previews;
  assert.equal(suggestedNum, 2);
  assert.deepEqual(choices, [{ num: 2, company: "Fictional Works", role: "Backend Engineer" }]);
  assert.doesNotMatch(JSON.stringify(previews), /private tail|fixture-message|user@example|applied 2024/);
  const body = { id, num: 2, confirm: true };
  for (const invalid of [{ ...body, confirm: false }, { ...body, num: "2" }, { ...body, notes: "injected" }]) {
    assert.equal((await post(invalid)).status, 400);
  }
  assert.equal((await post({ ...body, num: 7 })).status, 409);
  assert.equal(existsSync(log), false);
  const responses = await Promise.all([post(body), post(body)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  const history = readFileSync(log, "utf8");
  assert.match(history, /\| 1 \| 2 \| 2024-07-15 \| Fictional Works \| Backend Engineer \| Email \| jobs@fixture.example \|/);
  assert.equal(history.match(/\| Email \|/g).length, 1);
  assert.doesNotMatch(history, /Checking in|private tail|fixture-message/);
  assert.equal(readFileSync(tracker, "utf8"), header + backend + frontend);
  writeFileSync(tracker, header + row(2, "Backend Engineer", "Rejected") + row(7, "Backend Engineer"));
  assert.deepEqual(await items(), []);
  assert.equal((await post({ ...body, num: 7 })).status, 409);
});

test("ambiguous jobs require a choice and stale tracker or message snapshots cannot authorize it", async t => {
  const generic = { ...event, subject: "Fictional Works interview" };
  const { tracker, log, items, post, sync } = await fixture(t, backend + frontend, [generic]);
  const [{ id, suggestedNum, choices }] = await items();
  assert.equal(suggestedNum, null);
  assert.deepEqual(choices.map(c => c.num), [2, 7]);
  const body = { id, num: 7, confirm: true };
  writeFileSync(tracker, header + backend + row(7, "Design Lead"));
  assert.equal((await post(body)).status, 409);
  writeFileSync(tracker, header + backend + frontend);
  await sync([{ ...generic, text: "Changed message" }]);
  assert.equal((await post(body)).status, 409);
  assert.equal(existsSync(log), false);
  const [{ id: fresh }] = await items();
  assert.equal((await post({ ...body, id: fresh })).status, 200);
  assert.match(readFileSync(log, "utf8"), /\| 1 \| 7 \|/);
});

test("a stronger recruiter domain cannot transfer a closed title or requisition to its active peer", async t => {
  const rows = row(2, "Backend Engineer", "Rejected", "REQ-1234")
    + row(7, "Frontend Engineer", "Applied", "jobs@fixture.example; REQ-4321");
  const { items } = await fixture(t, rows, [
    event, { ...event, id: "closed-req", subject: "Fictional Works — REQ-1234" },
    { ...event, id: "conflict", subject: "Fictional Works — Backend Engineer, REQ-4321" },
    { ...event, id: "unknown", subject: "Fictional Works — REQ-9999" },
    { ...event, id: "live-req", subject: "Fictional Works — REQ-4321" },
  ]);
  assert.deepEqual((await items()).map(item => [item.subject, item.suggestedNum]), [["Fictional Works — REQ-4321", 7]]);
});

test("deleting a confirmed log entry retains only the receipt and permanently rejects replay", async t => {
  const { log, items, post } = await fixture(t);
  const [{ id }] = await items();
  const body = { id, num: 2, confirm: true };
  assert.equal((await post(body)).status, 200);
  const { DELETE } = await import("../../src/app/api/followups/log/route.ts");
  const response = await DELETE(new Request("http://fixture.invalid/api/followups/log", {
    method: "DELETE", body: JSON.stringify({ num: 1 }),
  }));
  assert.equal(response.status, 200);
  const history = readFileSync(log, "utf8");
  assert.match(history, /^<!-- \[sent:[a-f0-9]{64}\] -->$/m);
  assert.doesNotMatch(history, /jobs@fixture|Fictional Works|Backend Engineer/);
  assert.deepEqual(await items(), []);
  assert.equal((await post(body)).status, 409);
});

test("a manual email suppresses only its own choice without resolving an ambiguous message", async t => {
  const { log, items, post } = await fixture(t, backend + frontend, [{ ...event, subject: "Fictional Works interview" }]);
  writeFileSync(log, "| 8 | 2 | 2024-07-15 | Fictional Works | Backend Engineer | email | | manually logged |");
  const [{ id, choices, suggestedNum }] = await items();
  assert.deepEqual(choices.map(choice => choice.num), [7]);
  assert.equal(suggestedNum, null);
  assert.equal((await post({ id, num: 2, confirm: true })).status, 409);
  assert.equal((await post({ id, num: 7, confirm: true })).status, 200);
});

test("contacts redirected from a removed row belong to the remaining application", async t => {
  const { log, items } = await fixture(t, frontend, [{ ...event, subject: "Frontend Engineer" }]);
  writeFileSync(log, "| 8 | 9 | 2024-07-12 | Fictional Works | Frontend Engineer | Email | jobs@fixture.example | |\n"
    + "- moved #9 → #7 (2024-07-13)\n");
  assert.deepEqual((await items()).map(item => item.suggestedNum), [7]);
});

test("eligibility follows the cadence ledger, notes, profile switches and same-day manual emails", async t => {
  const { root, tracker, log, profile, items, post } = await fixture(t);
  const [{ id }] = await items();
  const confirm = () => post({ id, num: 2, confirm: true });
  writeFileSync(profile, "follow_ups:\n  enabled: false\n");
  assert.deepEqual(await items(), []);
  assert.equal((await confirm()).status, 409);
  writeFileSync(profile, "followup_cadence:\n  interview_followups: false\n");
  for (const rows of [
    row(2, "Backend Engineer", "Interview"), row(2, "Backend Engineer", "Rejected"),
    row(2, "Backend Engineer", "Applied", "applied 2024-07-16"), backend + row(2, "Other"),
  ]) {
    writeFileSync(tracker, header + rows);
    assert.deepEqual(await items(), []);
  }
  writeFileSync(tracker, header + row(2, "Backend Engineer"));
  writeFileSync(join(root, "external", "status-log.tsv"), "2\t2024-07-16\tEvaluated\tApplied\tset-status\t\n");
  assert.deepEqual(await items(), []);
  writeFileSync(tracker, header + backend);
  const manual = "| 8 | 2 | 2024-07-15 | Fictional Works | Backend Engineer | email | | manually logged |";
  writeFileSync(log, manual);
  assert.deepEqual(await items(), []);
  assert.equal((await confirm()).status, 409);
  assert.equal(readFileSync(log, "utf8"), manual);
});

test("invalid tracking snapshots do not leak cache contents or filesystem details", async t => {
  const { root, GET } = await fixture(t);
  writeFileSync(join(root, "data", "tracking", "events.json"), "private invalid snapshot");
  const response = await GET();
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "sent-read-failed" });
});
