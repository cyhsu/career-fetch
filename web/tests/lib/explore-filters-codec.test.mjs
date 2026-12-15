// The Explore page address carries the salary, workplace, employment-type and
// company filters, so a search is shareable and survives a reload.
//
// Run:  node --experimental-strip-types --test tests/lib/explore-filters-codec.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";

const load = () => import("../../src/lib/explore.ts");

test("the new filters round-trip through the URL", async () => {
  const { DEFAULT_FILTERS, filtersToParams, paramsToFilters } = await load();
  const f = {
    ...DEFAULT_FILTERS,
    salaryMin: 140_000,
    salaryMax: 220_000,
    workplace: ["remote", "hybrid"],
    employment: ["full_time"],
    onlyCompanies: ["Stripe", "Acme, Inc."],
    excludeCompanies: ["Initech"],
  };
  const back = paramsToFilters(new URLSearchParams(filtersToParams(f)));
  assert.equal(back.salaryMin, 140_000);
  assert.equal(back.salaryMax, 220_000);
  assert.deepEqual(back.workplace, ["remote", "hybrid"]);
  assert.deepEqual(back.employment, ["full_time"]);
  assert.deepEqual(back.onlyCompanies, ["Stripe", "Acme, Inc."]);
  assert.deepEqual(back.excludeCompanies, ["Initech"]);
});

test("defaults write none of the new keys", async () => {
  const { DEFAULT_FILTERS, filtersToParams } = await load();
  const sp = new URLSearchParams(filtersToParams(DEFAULT_FILTERS));
  for (const k of ["salmin", "salmax", "work", "type", "company", "nocompany"]) assert.equal(sp.has(k), false, k);
});

test("bad values are dropped, not trusted", async () => {
  const { DEFAULT_FILTERS, parseExplorePatch } = await load();
  const f = parseExplorePatch(
    { workplace: ["remote", "moon"], employment: "Full-time,gig", salaryMin: 300_000, salaryMax: 100_000 },
    DEFAULT_FILTERS,
  );
  assert.deepEqual(f.workplace, ["remote"]);
  assert.deepEqual(f.employment, ["full_time"]);
  assert.equal(f.salaryMin, 300_000);
  assert.equal(f.salaryMax, 0, "a ceiling under the floor is cleared");
});

test("a saved search from before these filters still parses", async () => {
  const { DEFAULT_FILTERS, parseExplorePatch } = await load();
  const old = { ...DEFAULT_FILTERS };
  for (const k of ["salaryMin", "salaryMax", "workplace", "employment", "onlyCompanies", "excludeCompanies"]) delete old[k];
  const f = parseExplorePatch({ positive: ["engineer"] }, old, true);
  assert.deepEqual(f.workplace, []);
  assert.deepEqual(f.onlyCompanies, []);
});
