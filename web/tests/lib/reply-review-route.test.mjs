import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const root = resolve(`.reply-review-${randomUUID()}`);
const tracker = join(root, "data", "applications.md");
const replies = join(root, "data", "reply-candidates.json");
const fixture = [
  "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |",
  "|---|---|---|---|---|---|---|---|---|",
  "| 2 | 2026-01-01 | Fictional Works | Backend Engineer | 4/5 | Applied | - | - | private fixture note |",
  "| 7 | 2026-01-02 | Fictional Works | Frontend Engineer | 4/5 | Applied | - | - | |", "",
].join("\n");
const message = {
  message_id: "pasted-123-a", subject: "Fictional Works", from: "jobs@fixture.example",
  body_snippet: "We would like to chat. <b>Untrusted</b>",
};
const env = {
  CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: tracker, CAREER_OPS_REPLY_CANDIDATES: "",
  CAREER_OPS_CODE_ROOT: fileURLToPath(new URL("../../../", import.meta.url)),
  CAREER_OPS_TRACKER_LOCK: join(root, "test.lock"),
};
const original = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
let route;
before(async () => {
  Object.assign(process.env, env);
  mkdirSync(join(root, "data"), { recursive: true });
  route = await import("@/app/api/status/reply/route.ts");
});
after(() => {
  for (const key of Object.keys(env)) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
  rmSync(root, { recursive: true, force: true });
});
beforeEach(() => {
  writeFileSync(tracker, fixture);
  writeFileSync(replies, JSON.stringify([message, { ...message, message_id: "pasted-432-b" }]));
});
const post = body => route.POST(new Request("http://127.0.0.1/api/status/reply", { method: "POST", body: JSON.stringify(body) }));
const preview = async () => (await route.GET()).json();

test("Web setup starts disconnected, requires current local consent and saves without polling", async t => {
  const setup = await import("@/app/api/tracking/setup/route.ts");
  const previous = process.env.CAREER_FETCH_TRACKING_SESSION;
  t.after(() => {
    if (previous === undefined) delete process.env.CAREER_FETCH_TRACKING_SESSION;
    else process.env.CAREER_FETCH_TRACKING_SESSION = previous;
  });
  const read = async () => (await setup.GET()).json();
  const submit = data => setup.POST(new Request("http://localhost/api/tracking/setup", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  }));
  delete process.env.CAREER_FETCH_TRACKING_SESSION;
  assert.deepEqual(await read(), { available: false });
  assert.equal((await submit({})).status, 403);
  const session = randomUUID();
  process.env.CAREER_FETCH_TRACKING_SESSION = session;
  const initial = await read();
  assert.equal(initial.provider, null);
  const account = "fictional@example.test";
  const command = { session, revision: initial.revision, action: "configure", provider: "microsoft", account, daily: null, confirm: true };
  assert.equal((await submit({ ...command, session: "old" })).status, 400);
  assert.equal((await submit({ ...command, confirm: false })).status, 400);
  assert.equal((await submit({ ...command, action: "tick" })).status, 400);
  assert.equal((await submit({ ...command, daily: "24:01" })).status, 422);
  const manual = await (await submit(command)).json();
  assert.equal(manual.provider, "microsoft");
  assert.equal(manual.lastSync, null);
  assert.equal(manual.webSchedule, false);
  assert.ok(!JSON.stringify(manual).includes(account));
  assert.equal((await submit(command)).status, 409);
  const daily = await (await submit({ ...command, account: "", revision: manual.revision, daily: "08:30" })).json();
  assert.equal(daily.webSchedule, true);
  assert.equal((await read()).daily, "08:30");
  assert.equal((await submit({ session, revision: daily.revision, action: "disconnect", confirm: true })).status, 200);
  const cleared = await read();
  assert.equal(cleared.provider, null);
  assert.equal((await submit({ ...command, daily: "08:30" })).status, 409);
  const reconnect = await submit({ ...command, revision: cleared.revision, daily: "08:30" });
  assert.equal(reconnect.status, 200);
  assert.equal((await submit({ session, revision: daily.revision, action: "disconnect", confirm: true })).status, 409);
  const current = await reconnect.json();
  assert.equal((await submit({ session, revision: current.revision, action: "disconnect", confirm: true })).status, 200);
});

test("the daily briefing shares the local inbox with confirmed replies, including after a fresh sync", async t => {
  const { trackingAction } = await import("../../../lib/tracking.mjs");
  const { GET } = await import("@/app/api/tracking/route.ts");
  const now = new Date();
  const readProvider = async () => [{
    id: "mock-provider-id", kind: "inbox", at: now.toISOString(), address: message.from,
    subject: "Interview invitation: Fictional Works – Backend Engineer",
    text: "We would like to invite you to an interview.",
  }];
  await trackingAction({ root, action: "configure", settings: { provider: "google", account: "user@example.test", daily: null } });
  t.after(() => trackingAction({ root, action: "disconnect" }));
  await trackingAction({ root, action: "sync", readProvider, now });
  const res = await GET();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const summary = await res.json();
  assert.equal(summary.replies, 2);
  assert.equal(summary.tracked, 2);
  assert.doesNotMatch(JSON.stringify(summary), /mock-provider-id|private fixture note|user@example/);
  const synced = (await preview()).items.find(item => item.target === "Interview");
  assert.equal(synced.suggestedNum, 2);
  assert.equal(readFileSync(tracker, "utf8"), fixture);
  assert.equal((await post({ id: synced.id, num: 2, confirm: true })).status, 200);
  await trackingAction({ root, action: "sync", readProvider, now });
  assert.equal((await (await GET()).json()).replies, 1);
  assert.match(readFileSync(tracker, "utf8"), /Backend Engineer \| 4\/5 \| Interview/);
});

test("review is read-only, stale or invented choices cannot write", async () => {
  const { items } = await preview();
  assert.equal(items.length, 1);
  assert.equal(items[0].suggestedNum, null);
  assert.deepEqual(items[0].choices.map(c => c.num), [2, 7]);
  assert.ok(!JSON.stringify(items).includes("private fixture note"));
  const action = { confirm: true, id: items[0].id, num: 7 };
  assert.equal((await post({ ...action, confirm: false })).status, 400);
  assert.equal((await post({ ...action, target: "Offer" })).status, 400);
  assert.equal((await post({ ...action, num: 54 })).status, 409);
  assert.equal(readFileSync(tracker, "utf8"), fixture);
  const replacement = fixture.replace("Frontend", "Platform");
  writeFileSync(tracker, replacement);
  assert.equal((await post(action)).status, 409);
  assert.equal(readFileSync(tracker, "utf8"), replacement);
});

test("only a unique named role is preselected; a duplicate row number cannot be confirmed", async () => {
  writeFileSync(replies, JSON.stringify([{ ...message, subject: "Fictional Works — Frontend Engineer" }]));
  const [named] = (await preview()).items;
  assert.equal(named.suggestedNum, 7);
  assert.equal(readFileSync(tracker, "utf8"), fixture);
  const duplicated = fixture.replace("| 2 |", "| 7 |");
  writeFileSync(tracker, duplicated);
  const [blocked] = (await preview()).items;
  assert.equal(blocked.suggestedNum, null);
  assert.equal((await post({ id: blocked.id, num: 7, confirm: true })).status, 409);
  assert.equal(readFileSync(tracker, "utf8"), duplicated);
});

test("a receipt notification and an altered message cannot authorize an update", async () => {
  const { items } = await preview();
  writeFileSync(replies, JSON.stringify([{ ...message, body_snippet: "Application received" }]));
  const [receipt] = (await preview()).items;
  assert.equal(receipt.target, null);
  for (const { id } of [items[0], receipt]) {
    assert.equal((await post({ id, num: 2, confirm: true })).status, 409);
  }
  assert.equal(readFileSync(tracker, "utf8"), fixture);
});

test("two competing confirmations update one row once through the canonical writer", async () => {
  const [item] = (await preview()).items;
  assert.equal(item.target, "Responded");
  const results = await Promise.all([2, 7].map(num => post({ id: item.id, num, confirm: true })));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const saved = readFileSync(tracker, "utf8");
  assert.equal(saved.match(/Responded/g)?.length, 1);
  assert.equal(saved.match(/\[reply-proposal:[0-9a-f]{64}\]/g)?.length, 1);
  assert.doesNotMatch(saved, /Untrusted|jobs@fixture/);
  assert.match(readFileSync(join(root, "data", "status-log.tsv"), "utf8"), /Applied\tResponded\treply-watch/);
  writeFileSync(replies, JSON.stringify([{ ...message, message_id: "pasted-777-c" }]));
  assert.deepEqual((await preview()).items, []);
  assert.equal((await post({ id: item.id, num: 7, confirm: true })).status, 409);
  assert.equal(readFileSync(tracker, "utf8"), saved);
});
