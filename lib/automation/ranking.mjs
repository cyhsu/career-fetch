/** T12: retrospective comparison only. Never reselect, score or advance a job. */
import { headingText, isExperienceHeading, normalizePandocLine } from '../cv-markdown.mjs';
import { aliasSectionKey } from '../cv-section-aliases.mjs';
import { digest, isDigest } from './recovery.mjs';

const bullet = /^(?:[-*+•▪]|\d+[.)])\s+/;
const actions = new Map([
  ['build', 'built'], ['maintain', 'maintained'], ['train', 'trained'], ['design', 'designed'],
  ['develop', 'developed'], ['deploy', 'deployed'], ['monitor', 'monitored'], ['test', 'tested'],
  ['manage', 'managed'], ['automate', 'automated'], ['implement', 'implemented'], ['lead', 'led'],
  ['operate', 'operated'], ['analyze', 'analyzed'], ['write', 'wrote'], ['review', 'reviewed'],
  ['migrate', 'migrated'], ['support', 'supported'], ['optimize', 'optimized'], ['audit', 'audited'],
].flatMap(([base, past]) => [[base, base], [past, base]]));

// Compare the entire action and object, including technology, scope and numbers.
// Don't pool words across bullets or treat a skills list as work experience.
function workKey(text) {
  const value = text.toLowerCase().replace(/\s+/g, ' ').replace(/[.;。；]$/, '');
  if (/\b(?:never|no|not|without|planned|proposed|would|could)\b|不曾|未曾|沒有/.test(value)) return null;
  if (/^(?:維護|訓練|設計|開發|建立|建置|部署|監控|測試|管理|分析|撰寫|審核|優化).{2,}/u.test(value)) return value;
  const [, verb, object] = /^([a-z]+) (.+)$/u.exec(value) ?? [];
  return actions.has(verb) ? `${actions.get(verb)} ${object}` : null;
}

function evidenceIndex(resume) {
  const index = new Map();
  let work = false;
  let fence;
  let comment = false;
  for (const [i, quote] of resume.split(/\r?\n/).entries()) {
    const text = quote.trim();
    if (fence) {
      if (text === fence) fence = null;
      continue;
    }
    if (comment || text.includes('<!--')) {
      comment = text.lastIndexOf('<!--') > text.lastIndexOf('-->') || !text.includes('-->');
      continue;
    }
    fence = text.match(/^(`{3,}|~{3,})/)?.[0];
    if (fence) continue;
    const section = headingText(normalizePandocLine(quote), 2);
    if (/^#\s/.test(text)) {
      work = false;
    } else if (section !== null) {
      work = isExperienceHeading(section) || aliasSectionKey(section) === 'projects';
    } else if (work && bullet.test(text)) {
      const key = workKey(text.replace(bullet, '').replace(/^I /i, ''));
      if (key && !index.has(key)) index.set(key, { source: 'resume.md', line: i + 1, quote });
    }
  }
  return index;
}

const duties = /^(?:(?:key |job |minimum |preferred |required )?(?:responsibilities|requirements|qualifications)|what you['’]ll do|what you will do|工作內容|工作職責|職務內容|職位要求|必備條件|任職資格)$/i;
const other = /^(?:benefits|about us|about the company|how to apply|福利|關於我們)$/i;

function requirements(cleanJd, index) {
  const items = [];
  let section = 'unknown';
  for (const [i, line] of cleanJd.split(/\r?\n/).entries()) {
    const title = line.trim().replace(/^#+\s*/, '').replace(/[:：]$/, '');
    if (duties.test(title) || other.test(title)) {
      section = duties.test(title) ? 'duties' : 'other';
      continue;
    }
    if (/^(?:#{1,6}\s+|[^:：]{1,80}[:：]$)/.test(line.trim())) {
      section = 'unknown';
      continue;
    }
    if (section === 'other' && !/\b(?:required|must)\b|必須|需具備/i.test(line)) continue;
    const listed = bullet.test(line.trim());
    for (const part of line.trim().replace(bullet, '').split(/(?<=[.!?])\s+|(?<=。)/)) {
      const text = part.trim();
      if (!text) continue;
      const action = text.replace(/^(?:(?:you (?:will|must)|must) |負責)/i, '');
      const key = workKey(action);
      if (section !== 'duties' && !listed && !key && !/\b(?:required|must|years?)\b|必須|需具備/i.test(text)) continue;
      items.push({ line: i + 1, text, evidence: index.get(key) ?? null });
    }
  }
  return items;
}

// Review labels are independent of ranking. A changed JD has a new T04
// fingerprint; a changed resume invalidates all line references.
function review(rows, judgments, resumeDigest) {
  const labels = new Map();
  if (!['human', 'synthetic'].includes(judgments?.kind) || judgments.resumeDigest !== resumeDigest
      || !Array.isArray(judgments.entries) || judgments.entries.length !== rows.length) return null;
  for (const entry of judgments.entries) {
    if (typeof entry?.worthOpening !== 'boolean' || labels.has(entry.fingerprint)
        || !Array.isArray(entry.supported) || !entry.supported.every(item =>
          typeof item?.requirement === 'string' && Number.isSafeInteger(item.line) && item.line > 0)) return null;
    labels.set(entry.fingerprint, entry);
  }
  if (!rows.every(row => labels.has(row.fingerprint))) return null;
  let unsupported = 0;
  for (const row of rows) {
    const { supported } = labels.get(row.fingerprint);
    for (const item of row.requirements) {
      if (item.evidence && !supported.some(ref => ref.requirement === item.text && ref.line === item.evidence.line)) {
        unsupported++;
        item.evidence = null;
        item.disputed = true;
        row.coverage = null;
      }
    }
  }
  const hits = order => order.slice(0, 10).filter(key => labels.get(key).worthOpening).length;
  return { kind: judgments.kind, unsupported, hits };
}

/**
 * Supply one trusted resume.md snapshot, then call compare(selectOffersResult,
 * judgments?) with T04's *selected* shortlist. The in-memory cache lasts one
 * round and cannot cross resumes. No deferred, blocked or raw JD input.
 *
 * Optional judgments: { kind: 'synthetic' | 'human', resumeDigest, entries:
 * [{ fingerprint, worthOpening: boolean, supported: [{requirement, line}] }] }.
 * List all accepted exact JD texts and 1-based resume lines, or [] for none.
 * Only a complete human review can recommend the alternative in this report.
 * Timings are incremental after T04, excluding the independent label audit.
 */
export function createRankingComparison({ confirmedResume }) {
  if (typeof confirmedResume !== 'string' || !confirmedResume.trim()) throw new TypeError('Confirmed resume required');
  const resumeDigest = digest(confirmedResume);
  let index;
  let previous = new Map();
  return function compare({ selected }, judgments) {
    if (!Array.isArray(selected)) throw new TypeError('T04 shortlist required');
    const start = performance.now();
    const baseline = selected.map(job => job.fingerprint);
    const baselineMs = performance.now() - start;
    const next = new Map();
    const proposedStart = performance.now();
    index ??= evidenceIndex(confirmedResume);
    let cacheHits = 0;
    const rows = selected.map(({ id, fingerprint, cleanJd, match }) => {
      if (!isDigest(fingerprint) || next.has(fingerprint) || !Number.isFinite(match?.score)
          || typeof cleanJd !== 'string' || !cleanJd.trim()) throw new TypeError('Invalid T04 selection');
      const cached = previous.get(fingerprint);
      const hit = cached?.cleanJd === cleanJd;
      if (hit) cacheHits++;
      const items = hit ? cached.items : requirements(cleanJd, index);
      next.set(fingerprint, { cleanJd, items });
      const count = items.filter(item => item.evidence).length;
      return { id, fingerprint, freeMatch: match.score, coverage: count / (items.length || 1),
        requirements: structuredClone(items) };
    });
    previous = next;
    // Stable sort retains T04's full tie-break order.
    const proposed = [...rows].sort((a, b) => b.coverage - a.coverage).map(row => row.fingerprint);
    const proposedMs = performance.now() - proposedStart;
    const audit = review(rows, judgments, resumeDigest);
    const oldHits = audit?.hits(baseline) ?? null;
    const newHits = audit?.hits(proposed) ?? null;
    const reason = !audit || rows.length < 30 ? 'review_incomplete'
      : audit.unsupported ? 'unsupported_evidence'
      : newHits <= oldHits ? 'no_improvement'
      : audit.kind !== 'human' ? 'human_review_pending' : 'improved';
    return {
      advisoryOnly: true, resumeDigest, rows, baseline, proposed,
      recommended: reason === 'improved' ? proposed : baseline, reason,
      metrics: {
        sample: rows.length, kind: audit?.kind ?? null, unsupported: audit?.unsupported ?? null,
        baseline: { top10WorthOpening: oldHits, elapsedMs: baselineMs, modelTokens: 0 },
        proposed: { top10WorthOpening: newHits, elapsedMs: proposedMs, modelTokens: 0, cacheHits },
      },
    };
  };
}
