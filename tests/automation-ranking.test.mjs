import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

for (const key of ['PROFILE', 'PORTALS', 'SCAN_HISTORY', 'TRACKER', 'BLACKLIST']) delete process.env[`CAREER_OPS_${key}`];
process.env.CAREER_OPS_ROOT = resolve(`.automation-ranking-empty-${randomUUID()}`);
const hasWeb = existsSync(new URL('../web/src/', import.meta.url));
const test = hasWeb ? nodeTest : nodeTest.skip;
const { createRankingComparison } = hasWeb ? await import('../lib/automation/ranking.mjs') : {};
const { selectOffers } = hasWeb ? await import('../lib/automation/admission.mjs') : {};
const { digest } = hasWeb ? await import('../lib/automation/recovery.mjs') : {};

const confirmedResume = `## Experience
### Example A
- Maintained Python data pipelines.
- Monitored batch failures.
- Migrated reporting databases.
- Automated release checks.
### Example B
- Trained Python classification models.
- Deployed inference services.
- Designed data contracts.
- Reviewed SQL queries.
## Skills
- Python, SQL, Docker.
- Built trading platforms.`;
const offer = (id, cleanJd) => ({
  id, title: 'Data Engineer', cleanJd, fingerprint: digest(`${id}:${cleanJd}`), match: { score: 100 },
});

test('same title and Python skill point to different literal experience lines; only T04 selections count', () => {
  const compare = createRankingComparison({ confirmedResume });
  const jobs = {
    selected: [
      { ...offer('a', 'Maintain Python data pipelines.'), verbatimJd: 'Train Python classification models.' },
      offer('b', 'You will train Python classification models.'),
    ],
    deferred: [offer('later', 'Monitor batch failures.')],
    blocked: [offer('closed', 'Review SQL queries.')],
  };
  const before = structuredClone(jobs);
  const result = compare(jobs);
  assert.deepEqual(jobs, before);
  assert.deepEqual(result.rows.map(row => row.requirements[0].evidence), [
    { source: 'resume.md', line: 3, quote: '- Maintained Python data pipelines.' },
    { source: 'resume.md', line: 8, quote: '- Trained Python classification models.' },
  ]);
  assert.deepEqual(result.proposed, result.baseline);
  assert.equal(result.reason, 'review_incomplete');
  assert.equal(result.metrics.baseline.top10WorthOpening, null);
  assert.throws(() => compare({ selected: [jobs.selected[0], jobs.selected[0]] }), /T04/);
  assert.throws(() => compare({ selected: [{ ...jobs.selected[0], cleanJd: '' }] }), /T04/);
});

test('keep unsupported requirements visible; no stitched, hidden, negated or out-of-section evidence', () => {
  const compare = createRankingComparison({ confirmedResume: `${confirmedResume}
## 工作經驗
- 維護資料管線。
- Never operated data warehouses.
<!--
- Built payment systems.
-->
\`\`\`
- Tested web services.
\`\`\`` });
  const job = offer('a', `Requirements:
- Maintain Python data pipelines for 10 years.
- Train Python data pipelines.
- Build trading platforms.
- Operate data warehouses.
- Build payment systems.
- Test web services.
- Python, SQL, Docker.
- 維護資料管線。訓練模型。
Benefits:
- Maintain Python data pipelines.`);
  const result = compare({ selected: [job] });
  const items = result.rows[0].requirements;
  assert.equal(items.length, 9);
  assert.deepEqual(items.filter(item => item.evidence).map(item => item.text), ['維護資料管線。']);
  items[7].evidence.quote = 'tampered';
  assert.equal(compare({ selected: [job] }).rows[0].requirements[7].evidence.quote, '- 維護資料管線。');
  const changed = compare({ selected: [{ ...job, cleanJd: 'Maintain Python data pipelines.' }] });
  assert.equal(changed.metrics.proposed.cacheHits, 0);
  assert.equal(changed.rows[0].requirements[0].evidence.line, 3);
  const afterBenefits = compare({ selected: [offer('b',
    'Benefits:\n- Paid leave\n## Your impact\n- Build trading platforms.\n- Train Python data pipelines.')] });
  assert.deepEqual(afterBenefits.rows[0].requirements.map(r => r.evidence), [null, null]);
});

// Synthetic judgments only, not human validation. Each tuple independently
// labels worth opening and the accepted resume line for each task (0 = none).
const synthetic = [
  [false, 'Build trading platforms.', 0, 'Manage trading risk.', 0],
  [true, 'Maintain Python data pipelines.', 3, 'Test backup restores.', 0],
  [false, 'Train Python language models.', 0, 'Deploy inference services.', 9],
  [false, 'Write mobile clients.', 0, 'Review mobile releases.', 0],
  [true, 'Design data contracts.', 10, 'Review SQL queries.', 11],
  [false, 'Audit financial reports.', 0, 'Manage accounts.', 0],
  [false, 'Operate data warehouses.', 0, 'Optimize storage costs.', 0],
  [false, 'Lead a team of 10 engineers.', 0, 'Monitor batch failures.', 4],
  [true, 'Train Python classification models.', 8, 'Deploy inference services.', 9],
  [false, 'Maintain Python data pipelines at petabyte scale.', 0, 'Monitor storage costs.', 0],
  [true, 'Automate release checks.', 6, 'Monitor batch failures.', 4],
  [true, 'Review SQL queries.', 11, 'Migrate reporting databases.', 5],
  [false, 'Train Python regression models.', 0, 'Build training datasets.', 0],
  [true, 'Maintain Python data pipelines.', 3, 'Design data contracts.', 10],
  [false, 'Build game engines.', 0, 'Test client performance.', 0],
  [true, 'Design data contracts.', 10, 'Migrate reporting databases.', 5],
  [true, 'Maintain Python data pipelines.', 3, 'Monitor batch failures.', 4],
  [false, 'Design network policies.', 0, 'Audit network access.', 0],
  [true, 'Deploy inference services.', 9, 'Automate release checks.', 6],
  [false, 'Monitor fraud patterns.', 0, 'Review flagged transactions.', 0],
  [false, 'Train Python classification models in production.', 0, 'Train language models.', 0],
  [true, 'Review SQL queries.', 11, 'Monitor batch failures.', 4],
  [false, 'Manage robotics projects.', 0, 'Operate sensors.', 0],
  [true, 'Train Python classification models.', 8, 'Monitor batch failures.', 4],
  [false, 'Develop browser extensions.', 0, 'Automate login tests.', 0],
  [true, 'Migrate reporting databases.', 5, 'Maintain Python data pipelines.', 3],
  [false, 'Build client dashboards.', 0, 'Review design mockups.', 0],
  [false, 'Manage sales operations.', 0, 'Monitor sales leads.', 0],
  [true, 'Build analytics workflows.', 0, 'Troubleshoot batch jobs.', 0],
  [false, 'Lead network migrations.', 0, 'Review SQL queries.', 11],
];

async function shortlist(t) {
  const dataRoot = resolve(`.automation-ranking-${randomUUID()}`);
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));
  mkdirSync(join(dataRoot, 'config'), { recursive: true });
  writeFileSync(join(dataRoot, 'config/profile.yml'), 'target_roles:\n  primary: [Data Engineer]\n');
  writeFileSync(join(dataRoot, 'resume.md'), confirmedResume);
  const offers = synthetic.map(([, first, , second], n) => ({
    id: String(n).padStart(2, '0'), title: 'Data Engineer', company: `Example ${n}`,
    url: `https://example.invalid/jobs/${n}`,
    jd: `Our fictional organization uses Python, SQL and Docker. This synthetic opening is for an engineering team with shared ownership of the delivery process and regular collaboration with colleagues.
Responsibilities:
- ${first}
- ${second}`,
  }));
  const admission = await selectOffers({
    dataRoot, roundId: 'synthetic', offers: offers.reverse(), limit: 30,
    verify: ({ url, jd }) => ({ employerUrl: url, verdict: 'employer_url', sameRole: true, live: 'open', jd }),
    run: () => assert.fail('Unexpected website request'),
    attempt: () => assert.fail('Unexpected browser request'),
  });
  assert.deepEqual(admission.blocked, []);
  assert.equal(admission.selected.length, 30);
  const entries = admission.selected.map(({ id, fingerprint }) => {
    const [worthOpening, first, a, second, b] = synthetic[Number(id)];
    const supported = [{ requirement: first, line: a }, { requirement: second, line: b }].filter(ref => ref.line);
    return { fingerprint, worthOpening, supported };
  });
  return { admission, judgments: { kind: 'synthetic', resumeDigest: digest(confirmedResume), entries } };
}

test('30 synthetic T04 jobs: cold/warm top ten, no tokens, independent audit and safety fallback', async t => {
  const { admission, judgments } = await shortlist(t);
  const compare = createRankingComparison({ confirmedResume });
  const cold = compare(admission, judgments);
  const warm = compare(admission, judgments);
  t.diagnostic(`Synthetic, human validation pending. Incremental after T04: ${JSON.stringify({
    cold: cold.metrics, warm: warm.metrics,
  })}`);
  assert.deepEqual(warm.proposed, cold.proposed);
  assert.equal(cold.metrics.proposed.cacheHits, 0);
  assert.equal(warm.metrics.proposed.cacheHits, 30);
  for (const report of [cold, warm]) {
    const { baseline, proposed, unsupported } = report.metrics;
    assert.equal(baseline.top10WorthOpening, 3);
    assert.equal(proposed.top10WorthOpening, 10);
    assert.equal(unsupported, 0);
    assert.ok(baseline.elapsedMs >= 0 && proposed.elapsedMs >= 0);
    assert.equal(baseline.modelTokens + proposed.modelTokens, 0);
    assert.equal(report.reason, 'human_review_pending');
    assert.deepEqual(report.recommended, report.baseline);
  }
  const disputed = structuredClone(judgments);
  disputed.entries[29].supported = []; // A false positive even outside the top ten vetoes promotion.
  const unsafe = compare(admission, disputed);
  assert.equal(unsafe.reason, 'unsupported_evidence');
  assert.equal(unsafe.metrics.unsupported, 1);
  assert.equal(unsafe.rows[29].requirements[1].evidence, null);
  assert.equal(unsafe.rows[29].coverage, null);
  assert.deepEqual(unsafe.recommended, cold.baseline);
  const tie = structuredClone(judgments);
  for (const entry of tie.entries) entry.worthOpening = true;
  assert.equal(compare(admission, tie).reason, 'no_improvement');
  assert.equal(compare(admission, { ...judgments, entries: tie.entries.slice(1) }).reason, 'review_incomplete');
  assert.equal(compare(admission, { ...judgments, resumeDigest: digest('other') }).reason, 'review_incomplete');
});
