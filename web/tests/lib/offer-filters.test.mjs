// Explore's posting filters: salary range, workplace, employment type, and the
// company include / exclude lists. A posting that states none of a value is kept.
//
// Run:  node --test tests/lib/offer-filters.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { passesOfferFilters, salaryLabel, usdRange, workplaceOf } from "../../src/lib/offer-filters.mjs";

const job = (extra = {}) => ({ company: "Acme", location: "Austin, TX", ...extra });

test("no filters set keeps every posting", () => {
  assert.equal(passesOfferFilters(job(), {}), true);
});

test("salary: an overlapping range passes, one wholly outside does not", () => {
  const f = { salaryMin: 150_000 };
  assert.equal(passesOfferFilters(job({ salary: { min: 120_000, max: 180_000, currency: "USD" } }), f), true);
  assert.equal(passesOfferFilters(job({ salary: { min: 90_000, max: 130_000, currency: "USD" } }), f), false);
  assert.equal(passesOfferFilters(job({ salary: { min: 260_000, max: 300_000 } }), { salaryMax: 250_000 }), false);
});

test("salary: a posting with no salary, or a non-USD one, is kept", () => {
  assert.equal(passesOfferFilters(job(), { salaryMin: 200_000 }), true);
  assert.equal(passesOfferFilters(job({ salary: { min: 50_000, max: 60_000, currency: "EUR" } }), { salaryMin: 200_000 }), true);
});

test("workplace: a stated type must be selected; Remote in the location counts", () => {
  assert.equal(passesOfferFilters(job({ workplaceType: "onsite" }), { workplace: ["remote"] }), false);
  assert.equal(passesOfferFilters(job({ workplaceType: "hybrid" }), { workplace: ["remote", "hybrid"] }), true);
  assert.equal(passesOfferFilters(job({ location: "Remote - US" }), { workplace: ["onsite"] }), false);
  assert.equal(passesOfferFilters(job(), { workplace: ["remote"] }), true, "unstated is kept");
  assert.equal(workplaceOf({ workplaceType: "On-site" }), "onsite");
});

test("employment type: a stated type must be selected; unstated is kept", () => {
  assert.equal(passesOfferFilters(job({ employmentType: "contract" }), { employment: ["full_time"] }), false);
  assert.equal(passesOfferFilters(job({ employmentType: "full_time" }), { employment: ["full_time"] }), true);
  assert.equal(passesOfferFilters(job(), { employment: ["full_time"] }), true);
});

test("companies: whole-name, case-insensitive include and exclude", () => {
  assert.equal(passesOfferFilters(job({ company: "Stripe" }), { onlyCompanies: ["stripe"] }), true);
  assert.equal(passesOfferFilters(job({ company: "Stripe Climate" }), { onlyCompanies: ["Stripe"] }), false);
  assert.equal(passesOfferFilters(job({ company: "  Acme  " }), { excludeCompanies: ["ACME"] }), false);
});

test("salaryLabel and usdRange read one-sided and USD-only ranges", () => {
  assert.equal(salaryLabel({ min: 120_000, max: 180_000, currency: "USD" }), "$120k–$180k");
  assert.equal(salaryLabel({ max: 150_000 }), "$150k");
  assert.equal(salaryLabel(undefined), null);
  assert.equal(usdRange({ min: 1, currency: "GBP" }), null);
  assert.equal(usdRange({ min: 0, max: 0 }), null);
});
