// Tests for the first-run product tour model (src/lib/tour/steps.mjs).
//
// Run:  node --test tests/lib/product-tour.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  TOUR_STEPS,
  TOUR_VERSION,
  parseTourState,
  placeCard,
  resolveTarget,
  shouldOfferTour,
} from "../../src/lib/tour/steps.mjs";
import { ZH_TW } from "../../src/lib/i18n/zh-TW.mjs";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");
const read = (rel) => readFileSync(join(SRC, rel), "utf8");

test("the tour walks the setup order: AI, resume, profile, portals, score, track, follow up, Today, wrap-up", () => {
  assert.deepEqual(TOUR_STEPS.map((s) => s.id), [
    "connect-ai", "resume", "profile", "portals", "evaluate", "pipeline", "followups", "today", "done",
  ]);
  assert.equal(new Set(TOUR_STEPS.map((s) => s.id)).size, TOUR_STEPS.length, "step ids are unique");
});

test("every step names at least one target and has a title and body", () => {
  for (const s of TOUR_STEPS) {
    assert.ok(s.targets.length > 0, `${s.id} has no target`);
    assert.ok(s.title.trim() && s.body.trim(), `${s.id} is missing text`);
  }
});

test("every nav target is a real sidebar destination, and the other anchors exist in the markup", () => {
  const navItems = read("lib/nav-items.ts");
  const anchors = new Set();
  for (const rel of ["components/app-shell.tsx", "components/assistant-console.tsx", "components/home/first-run-home.tsx", "components/language-switch.tsx", "components/tour/product-tour.tsx"]) {
    for (const m of read(rel).matchAll(/data-tour="([^"]+)"/g)) anchors.add(m[1]);
  }
  assert.ok(read("components/app-shell.tsx").includes("data-tour={`nav:${href}`}"), "sidebar links carry nav:<href> anchors");
  for (const s of TOUR_STEPS) {
    for (const target of s.targets) {
      if (target.startsWith("nav:")) {
        const href = target.slice(4);
        assert.ok(navItems.includes(`href: "${href}"`), `${s.id}: ${href} is not in NAV_ITEMS`);
      } else {
        assert.ok(anchors.has(target), `${s.id}: no element carries data-tour="${target}"`);
      }
    }
  }
});

test("the resume step falls back to the sidebar link once the drop box is gone", () => {
  const step = TOUR_STEPS.find((s) => s.id === "resume");
  assert.equal(resolveTarget(step, () => true), "resume");
  assert.equal(resolveTarget(step, (n) => n !== "resume"), "nav:/cv");
  assert.equal(resolveTarget(step, () => false), null, "no target: a centered card");
});

test("every tour string has a Traditional Chinese translation", () => {
  const ui = ["Product tour", "Welcome to career-fetch", "Not now", "Start the tour", "Step {n} of {total}", "Skip tour", "Back", "Next", "Finish", "Close the tour", "Language"];
  for (const key of [...TOUR_STEPS.flatMap((s) => [s.title, s.body]), ...ui]) {
    assert.ok(Object.hasOwn(ZH_TW, key), `missing zh-TW for: ${key}`);
  }
});

test("the welcome offer shows once: unseen or an older tour version, never after done or dismissed", () => {
  assert.equal(shouldOfferTour(parseTourState(null)), true);
  assert.equal(shouldOfferTour(parseTourState("not json")), true);
  assert.equal(shouldOfferTour(parseTourState(JSON.stringify({ status: "done", version: TOUR_VERSION }))), false);
  assert.equal(shouldOfferTour(parseTourState(JSON.stringify({ status: "dismissed", version: TOUR_VERSION }))), false);
  assert.equal(shouldOfferTour(parseTourState(JSON.stringify({ status: "done", version: TOUR_VERSION - 1 }))), true);
  assert.deepEqual(parseTourState(JSON.stringify({ status: "weird", version: 1 })), { status: "unseen", version: 0 });
});

test("the card sits right of a sidebar item, below a wide element, centered with no target, and stays on screen", () => {
  const vp = { width: 1400, height: 900 };
  const card = { width: 340, height: 220 };
  const nav = placeCard({ top: 300, left: 16, width: 207, height: 36 }, vp, card);
  assert.equal(nav.placement, "right");
  assert.equal(nav.left, 16 + 207 + 14);
  const wide = placeCard({ top: 100, left: 300, width: 1080, height: 200 }, vp, card);
  assert.equal(wide.placement, "below");
  const low = placeCard({ top: 760, left: 300, width: 1080, height: 100 }, vp, card);
  assert.equal(low.placement, "above");
  assert.ok(low.top >= 12);
  const none = placeCard(null, vp, card);
  assert.equal(none.placement, "center");
  const nearBottom = placeCard({ top: 870, left: 16, width: 207, height: 20 }, vp, card);
  assert.ok(nearBottom.top + card.height <= vp.height - 12, "clamped above the bottom edge");
});
