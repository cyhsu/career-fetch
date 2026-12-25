// The Traditional Chinese catalog (src/lib/i18n/zh-TW.mjs) keeps every
// placeholder and rich-text tag its English key has, so a translation cannot
// drop a value or break a link.
//
// Run:  node --test tests/lib/i18n-zh-tw.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { ZH_TW } from "../../src/lib/i18n/zh-TW.mjs";
import { makeT } from "../../src/lib/i18n/core.mjs";

const tokens = (s) => [...s.matchAll(/\{(\w+)\}|<\/?(\w+)>/g)].map((m) => m[0]).sort();

test("every zh-TW translation keeps its key's placeholders and tags", () => {
  for (const [key, value] of Object.entries(ZH_TW)) {
    assert.ok(typeof value === "string" && value.trim(), `empty translation for ${key}`);
    assert.deepEqual(tokens(value), tokens(key), `placeholder/tag mismatch for: ${key}`);
  }
});

test("zh-TW translates what it has and falls back to English for the rest", () => {
  const t = makeT("zh-TW");
  assert.equal(t("Today"), "今日");
  assert.equal(t("Step {n} of {total}", { n: 2, total: 9 }), "第 2 步，共 9 步");
  assert.equal(t("A string nobody translated"), "A string nobody translated");
});
