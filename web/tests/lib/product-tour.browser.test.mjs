// Chrome regression for the first-run product tour: start the local web server
// against disposable data (node tests/fixtures/blank.mjs) with the tour offer
// on, then PRODUCT_TOUR_TEST_URL=http://127.0.0.1:3000 node --test this-file.mjs.
// tests/browser-suites.mjs does both (CAREER_OPS_WEB_TOUR=on for this suite).
import assert from "node:assert/strict";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

const url = process.env.PRODUCT_TOUR_TEST_URL;

test("a fresh visit offers the tour once; it walks nine steps, highlights each target, and switches to Traditional Chinese", {
  skip: liveServerSkip("PRODUCT_TOUR_TEST_URL"),
  timeout: 180_000,
}, async (t) => {
  const origin = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: "en-US" });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`${origin.origin}/`);
  const offer = page.getByRole("dialog", { name: "Welcome to career-fetch" });
  await offer.waitFor();
  await page.getByRole("button", { name: "Start the tour" }).click();

  const card = page.getByRole("dialog", { name: /^\d\. / });
  const expected = [
    ["1. Connect your AI", "nav:/config"],
    // The blank fixture already has a resume.md, so the drop box is not on the
    // page and the step falls back to the sidebar's Resume link.
    ["2. Add your resume", ["resume", "nav:/cv"]],
    ["3. Tell it what you want", "ask"],
    ["4. Choose companies to watch", "nav:/portals"],
    ["5. Score a job", "nav:/workspace"],
    ["6. Track every application", "nav:/pipeline"],
    ["7. Follow up on time", "nav:/followups"],
    ["8. Start each day on Today", "nav:/"],
    ["9. That's the loop", "tour-launcher"],
  ];
  const present = async (name) => (await page.locator(`[data-tour="${name}"]`).count()) > 0;
  for (const [i, [title, targets]] of expected.entries()) {
    let target = null;
    for (const name of [targets].flat()) if (!target && (await present(name))) target = name;
    assert.ok(target, `${title}: none of ${[targets].flat().join(", ")} is on the page`);
    await card.getByRole("heading", { name: title, exact: true }).waitFor();
    // textContent, not innerText: the counter is styled uppercase.
    assert.ok((await card.textContent()).includes(`Step ${i + 1} of 9`), `${title}: step counter`);
    // The highlight ring frames the target element: same box, within the
    // padding. It slides between steps (a 200 ms transition), so poll until it
    // settles rather than reading it mid-move.
    let ring = null;
    let el = null;
    for (let tries = 0; tries < 20; tries++) {
      ring = await page.locator(".ring-brand.pointer-events-none").boundingBox();
      el = await page.locator(`[data-tour="${target}"]`).first().boundingBox();
      if (ring && el && Math.abs(ring.x - el.x) <= 10 && Math.abs(ring.y - el.y) <= 10) break;
      await page.waitForTimeout(50);
    }
    assert.ok(ring && el, `${title}: highlight and target both on screen`);
    assert.ok(Math.abs(ring.x - el.x) <= 10 && Math.abs(ring.y - el.y) <= 10, `${title}: highlight sits on ${target} (ring ${JSON.stringify(ring)}, target ${JSON.stringify(el)})`);
    if (i < expected.length - 1) await card.getByRole("button", { name: "Next" }).click();
  }
  await card.getByRole("button", { name: "Finish" }).click();
  await card.waitFor({ state: "detached" });

  // Seen once: a reload does not offer it again.
  await page.reload();
  await page.getByRole("main").waitFor();
  await page.waitForTimeout(800);
  assert.equal(await offer.count(), 0, "the offer does not come back after Finish");

  // The sidebar's compass replays it.
  await page.getByRole("button", { name: "Product tour" }).click();
  await card.getByRole("heading", { name: "1. Connect your AI" }).waitFor();
  await page.keyboard.press("Escape");
  await card.waitFor({ state: "detached" });

  // The globe switches the interface language, and it sticks across a reload.
  await page.getByRole("combobox", { name: "Language" }).selectOption("zh-TW");
  await page.getByRole("link", { name: "求職流程", exact: true }).waitFor();
  await page.reload();
  await page.getByRole("link", { name: "求職流程", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.lang), "zh-TW");
  await page.getByRole("button", { name: "操作導覽" }).click();
  await page.getByRole("dialog", { name: "1. 連接你的 AI" }).waitFor();

  assert.deepEqual(errors, []);
});

test("the welcome dialog switches to Traditional Chinese before the tour starts, and a zh-TW browser opens in it", {
  skip: liveServerSkip("PRODUCT_TOUR_TEST_URL"),
  timeout: 120_000,
}, async (t) => {
  const origin = new URL(url);
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());

  // An English browser: pick 繁體中文 in the dialog, then start.
  const en = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: "en-US" });
  const page = await en.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(`${origin.origin}/`);
  await page.getByRole("dialog", { name: "Welcome to career-fetch" }).waitFor();
  await page.getByRole("button", { name: "繁體中文" }).click();
  const zhOffer = page.getByRole("dialog", { name: "歡迎使用 career-fetch" });
  await zhOffer.waitFor();
  assert.equal(await page.getByRole("button", { name: "繁體中文" }).getAttribute("aria-pressed"), "true");
  await page.getByRole("button", { name: "開始導覽" }).click();
  await page.getByRole("dialog", { name: "1. 連接你的 AI" }).waitFor();
  await en.close();

  // A Traditional Chinese browser with no choice made yet opens in it.
  const zh = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: "zh-TW" });
  const zhPage = await zh.newPage();
  zhPage.setDefaultTimeout(15_000);
  await zhPage.goto(`${origin.origin}/`);
  await zhPage.getByRole("dialog", { name: "歡迎使用 career-fetch" }).waitFor();
  assert.equal(await zhPage.evaluate(() => document.documentElement.lang), "zh-TW");
  await zh.close();
});
