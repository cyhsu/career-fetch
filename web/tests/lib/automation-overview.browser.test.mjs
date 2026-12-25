import assert from "node:assert/strict";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

test("two automation tabs converge on one pause within the next poll", {
  skip: liveServerSkip("AUTOMATION_TEST_URL"), timeout: 90_000,
}, async t => {
  const { origin, hostname } = new URL(process.env.AUTOMATION_TEST_URL);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(hostname));
  const endpoint = origin + "/api/automation/overview";
  const first = await fetch(endpoint);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "no-store");
  const data = await first.json();
  assert.deepEqual(data.jobs.map(job => job.job_id).sort(), ["offline-low-fit", "offline-tab-test"]);
  assert.doesNotMatch(JSON.stringify(data), /fictional-private-answer|inputs|answers/);
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: "en-US" });
  const question = "Which cities are acceptable for this position?";
  const reads = [];
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.href === `${origin}/api/answers/reuse`) {
      reads.push(route.request().postDataJSON().action);
      return route.fulfill({ json: {
        revision: 1, grants: [], groups: [{ key: "location", question, shareable: false,
          items: [{ id: "question", report_num: 29, company: "Fictional", role: "Tester", question }] }],
      } });
    }
    if (url.origin !== origin || (url.pathname.startsWith("/api/") && url.href !== endpoint)) return route.abort();
    return route.continue();
  });
  const [a, b] = await Promise.all([context.newPage(), context.newPage()]);
  await a.goto(origin + "/automation");
  const tab = page => page.locator("#job-offline-tab-test");
  const pause = tab(a).getByRole("button", { name: "Pause", exact: true });
  await pause.waitFor();
  await context.addCookies([{ name: "career-ops-locale", value: "zh-TW", url: origin }]);
  await b.goto(origin + "/automation");
  await tab(b).getByRole("button", { name: "暫停", exact: true }).waitFor();
  assert.equal(await b.getByRole("link", { name: "自動化總覽", exact: true }).getAttribute("href"), "/automation");
  assert.equal(await b.getByRole("link", { name: "核對回信", exact: true }).getAttribute("href"), "/replies");
  const post = a.waitForResponse(r => r.url() === endpoint && r.request().method() === "POST");
  await pause.click();
  assert.equal((await post).status(), 200);
  const start = performance.now();
  const next = await b.waitForResponse(r => r.url() === endpoint, { timeout: 6500 });
  const primary = overview => overview.jobs.find(job => job.job_id === "offline-tab-test");
  assert.equal(primary(await next.json()).status, "paused");
  await tab(b).getByRole("button", { name: "恢復", exact: true }).waitFor({ timeout: 1000 });
  t.diagnostic(`Second tab refreshed in ${(performance.now() - start).toFixed()} ms on the first poll.`);
  const { job_id, revision, version } = primary(data);
  const stale = await context.request.post(endpoint, { data: { job_id, revision, version, action: "cancel" } });
  assert.equal(stale.status(), 409);
  assert.equal(primary(await (await fetch(endpoint)).json()).status, "paused");

  const low = b.locator("#job-offline-low-fit");
  const href = await low.getByRole("link", { name: "開啟報告 #31" }).getAttribute("href");
  const target = await context.request.get(new URL(href, origin).href, { maxRedirects: 0 });
  assert.equal(target.status(), 307);
  assert.equal(target.headers().location, "/pipeline/7");
  await low.getByText("不建議申請。").waitFor();
  await low.getByText("手動推進").click();
  const reason = low.getByRole("textbox");
  const save = low.getByRole("button", { name: "儲存手動例外" });
  await reason.fill("   ");
  assert.equal(await save.isDisabled(), true);
  await reason.fill("這個職缺提供我想轉入的技術領域培訓");
  await save.click();
  await low.getByText(/已記錄手動例外/).waitFor({ timeout: 6000 });
  assert.match(await low.innerText(), /3\.99\/5/);
  assert.doesNotMatch(await (await fetch(endpoint)).text(), /培訓/);
  assert.deepEqual(reads, []);
  assert.equal(await b.getByRole("link", { name: "確認故事來源" }).getAttribute("href"), "/automation/evidence");
  await b.locator("#questions summary").click();
  await b.getByRole("checkbox", { name: `#29 Fictional — Tester: ${question}` }).waitFor();
  assert.deepEqual([...new Set(reads)], ["pending"]); // Strict Mode can mount effects twice.
});
