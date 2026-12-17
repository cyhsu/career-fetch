// tests/search-keywords.test.mjs: job-search keywords from the candidate's own
// files, in core / related / stretch tiers (lib/search-keywords.mjs).
//
// Run:  node --test tests/search-keywords.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { profileTitles, resumeTitles, salaryRange, suggestKeywords } from '../lib/search-keywords.mjs';

const resume = readFileSync(new URL('../examples/resume-example.md', import.meta.url), 'utf8');
const profile = load(readFileSync(new URL('../config/profile.example.yml', import.meta.url), 'utf8'));
const byTier = (r, tier) => r.suggestions.filter((s) => s.tier === tier).map((s) => s.keyword);

test('resume titles come from the Experience section, a combined title split in two', () => {
  const titles = resumeTitles(resume);
  assert.ok(titles.includes('Senior ML Engineer'));
  assert.ok(titles.includes('ML Platform Lead'));
  assert.ok(titles.includes('ML Engineer'));
  assert.ok(!titles.some((t) => t.includes('Kafka')), 'bullets are not titles');
});

test('core holds the target roles and the held titles without the level word', () => {
  const r = suggestKeywords({ resume, profile });
  const core = byTier(r, 'core');
  assert.ok(core.includes('Senior AI Engineer'));
  assert.ok(core.includes('ML Engineer'));
  assert.ok(r.suggestions.every((s) => s.from), 'every keyword names its source');
});

test('related titles need two of the specialty skills in the candidate text', () => {
  const r = suggestKeywords({ resume, profile });
  assert.ok(byTier(r, 'related').includes('Platform Engineer'));
  const thin = suggestKeywords({ resume: '## Experience\n\n**Backend Engineer**\n\n- Wrote Go services.' });
  assert.ok(!byTier(thin, 'related').includes('Platform Engineer'), 'no Kubernetes/Terraform in the text');
});

test('stretch goes one level above a held title', () => {
  const r = suggestKeywords({ resume: '## Experience\n\n**Senior Data Analyst**\n\n- SQL dashboards.' });
  assert.ok(byTier(r, 'stretch').includes('Staff Data Analyst'));
});

test('master-profile titles count only when verified', () => {
  const cp = { experiences: [{ label: 'Acme -- Remote', facts: [
    { text: 'Product Designer', review_status: 'verified' },
    { text: 'Design Manager', review_status: 'needs_review' },
    { text: 'Shipped the onboarding redesign for 2M users.', review_status: 'verified' },
  ] }] };
  assert.deepEqual(profileTitles(cp), ['Product Designer']);
});

test('nothing on file gives nothing, never invented titles', () => {
  const r = suggestKeywords({});
  assert.deepEqual(r.suggestions, []);
  assert.equal(r.salary, null);
});

test('salary ballpark: the minimum is the floor, the target range top is the ceiling', () => {
  assert.deepEqual(salaryRange(profile), { min: 120000, max: 200000 });
  assert.deepEqual(salaryRange({ compensation: { target_range: '$140K-180K' } }), { min: 140000, max: 180000 });
  assert.equal(salaryRange({ compensation: { target_range: '$60/hr' } }), null);
});
