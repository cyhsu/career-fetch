// tests/job-match.test.mjs: the free four-level match (lib/job-match.mjs).
//
// Run:  node --test tests/job-match.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  levelFor, titleScore, candidateSkills, verifiedProfileTexts, matchJob, MIN_JD_SKILLS, TITLE_ONLY_MAX,
} from '../lib/job-match.mjs';

test('levels: perfect is over 90, then high, medium, low', () => {
  assert.equal(levelFor(91), 'perfect');
  assert.equal(levelFor(90), 'high');
  assert.equal(levelFor(70), 'high');
  assert.equal(levelFor(69), 'medium');
  assert.equal(levelFor(45), 'medium');
  assert.equal(levelFor(44), 'low');
});

test('titleScore ignores seniority words and takes the best target', () => {
  assert.equal(titleScore('Senior Backend Engineer', ['backend engineer']), 1);
  assert.equal(titleScore('Data Analyst', ['backend engineer', 'data analyst']), 1);
  assert.equal(titleScore('Sales Manager', ['backend engineer']), 0);
  assert.equal(titleScore('', ['backend engineer']), null);
  assert.equal(titleScore('Engineer', []), null);
});

test('verifiedProfileTexts keeps only verified facts', () => {
  const profile = {
    skills: [{ text: 'Python and Kubernetes', review_status: 'verified' }, { text: 'Rust', review_status: 'needs_review' }],
    experiences: [{ label: 'Acme', facts: [{ text: 'Built Terraform modules', review_status: 'verified' }] }],
  };
  const texts = verifiedProfileTexts(profile);
  assert.ok(texts.includes('Python and Kubernetes'));
  assert.ok(texts.includes('Built Terraform modules'));
  assert.ok(!texts.some((t) => t.includes('Rust')));
  assert.deepEqual(verifiedProfileTexts(null), []);
});

test('a JD naming enough skills is scored on title and skills', () => {
  const skills = candidateSkills(['Python, Kubernetes, AWS, Terraform, PostgreSQL']);
  const jd = 'You will use Python, Kubernetes, AWS, Terraform and PostgreSQL every day.';
  const m = matchJob({ title: 'Senior Platform Engineer', description: jd }, { targets: ['platform engineer'], skills });
  assert.equal(m.basis, 'skills');
  assert.equal(m.level, 'perfect');
  assert.ok(m.score > 90);
  assert.deepEqual(m.missing, []);
});

test('missing skills lower the level and are listed', () => {
  const skills = candidateSkills(['Python']);
  const jd = 'Python, Go, Rust, Kubernetes and Kafka.';
  const m = matchJob({ title: 'Platform Engineer', description: jd }, { targets: ['platform engineer'], skills });
  assert.equal(m.basis, 'skills');
  assert.ok(m.matched.length >= 1);
  assert.ok(m.missing.length >= MIN_JD_SKILLS - 1);
  assert.notEqual(m.level, 'perfect');
});

test('no JD, or too few JD skills, falls back to the title and says so', () => {
  const skills = candidateSkills(['Python, Kubernetes']);
  const m = matchJob({ title: 'Platform Engineer' }, { targets: ['platform engineer'], skills });
  assert.equal(m.basis, 'title');
  assert.equal(m.score, TITLE_ONLY_MAX);
  assert.equal(m.level, 'high', 'a title alone never reaches perfect');
  const thin = matchJob({ title: 'Platform Engineer', description: 'We like Python.' }, { targets: ['platform engineer'], skills });
  assert.equal(thin.basis, 'title');
});

test('nothing to compare returns null', () => {
  assert.equal(matchJob({ title: '' }, { targets: [], skills: new Set() }), null);
});
