// @ts-check
/**
 * job-match.mjs: the free four-level match for a discovered posting.
 *
 * Score = 40% title + 60% skills, 0-100. No model call, no tokens.
 *
 *   title   best word overlap between the posting title and one of the
 *           candidate's target roles (seniority words ignored).
 *   skills  of the hard skills the JD names, the share the candidate's
 *           experience also names. The candidate's skills come from resume.md
 *           plus the verified facts in data/career-profile.yml. Both sides go
 *           through skill-extract.mjs, so "k8s" and "Kubernetes" are one skill.
 *
 * A posting with no readable JD, or one naming fewer than MIN_JD_SKILLS
 * skills, is scored on the title alone and marked `basis: "title"`. A title
 * alone tops out at TITLE_ONLY_MAX (high), so "perfect" always means the
 * skills were checked too.
 *
 * This is a triage estimate. It never replaces the evaluation's 1-5 score,
 * and it never invents a skill: it only counts what both texts already say.
 */

import { extractSkills } from '../skill-extract.mjs';

export const MATCH_LEVELS = /** @type {const} */ (['low', 'medium', 'high', 'perfect']);
export const TITLE_WEIGHT = 0.4;
export const SKILL_WEIGHT = 0.6;
/** Below this many JD skills the skill share is too noisy to count. */
export const MIN_JD_SKILLS = 3;
/** Highest score a title-only match can reach: high, never perfect. */
export const TITLE_ONLY_MAX = 80;

/** Score (0-100) → level. Perfect is over 90, as the product promises. */
export function levelFor(score) {
  if (score > 90) return 'perfect';
  if (score >= 70) return 'high';
  if (score >= 45) return 'medium';
  return 'low';
}

const TOKEN_RE = /[\p{L}\p{N}+#.]+/gu;
const SENIORITY = new Set([
  'junior', 'jr', 'mid', 'middle', 'senior', 'sr', 'staff', 'principal',
  'lead', 'head', 'chief', 'associate', 'assistant', 'intern', 'internship',
  'entry', 'level', 'ii', 'iii', 'iv', 'i',
]);

/** @param {unknown} text */
function titleTokens(text) {
  const raw = String(text ?? '').toLowerCase().match(TOKEN_RE) ?? [];
  return raw.map((t) => t.replace(/\.+$/, '')).filter((t) => t.length > 1 && !SENIORITY.has(t));
}

/**
 * Best share (0-1) of one target role's words found in the title, or null when
 * either side has no usable words.
 * @param {string} title
 * @param {string[]} targets
 */
export function titleScore(title, targets) {
  const have = new Set(titleTokens(title));
  if (!have.size || !Array.isArray(targets)) return null;
  let best = -1;
  for (const target of targets) {
    const want = [...new Set(titleTokens(target))];
    if (!want.length) continue;
    let hits = 0;
    for (const t of want) if (have.has(t)) hits++;
    best = Math.max(best, hits / want.length);
  }
  return best < 0 ? null : best;
}

/**
 * The candidate's skill set, from any texts of their own (resume.md, verified
 * master-profile facts). Canonical names from skill-extract.mjs.
 * @param {string[]} texts
 * @returns {Set<string>}
 */
export function candidateSkills(texts) {
  const out = new Set();
  for (const t of texts) for (const s of extractSkills(String(t ?? ''))) out.add(s);
  return out;
}

/**
 * Verified fact texts from a Master Career Profile object (data/career-profile.yml).
 * Facts still `needs_review` are left out: an unreviewed import is not yet the
 * candidate's own statement.
 * @param {any} profile
 * @returns {string[]}
 */
export function verifiedProfileTexts(profile) {
  if (!profile || typeof profile !== 'object') return [];
  const out = [];
  const take = (f) => { if (f && f.review_status === 'verified' && typeof f.text === 'string') out.push(f.text); };
  for (const key of ['summary', 'certifications', 'skills']) (Array.isArray(profile[key]) ? profile[key] : []).forEach(take);
  for (const key of ['experiences', 'projects', 'education']) {
    for (const entry of Array.isArray(profile[key]) ? profile[key] : []) {
      if (typeof entry?.label === 'string') out.push(entry.label);
      (Array.isArray(entry?.facts) ? entry.facts : []).forEach(take);
    }
  }
  return out;
}

/**
 * @typedef {{ level: 'low'|'medium'|'high'|'perfect', score: number, basis: 'skills'|'title',
 *             title: number|null, skills: number|null, matched: string[], missing: string[] }} JobMatch
 */

/**
 * Score one posting.
 * @param {{ title: string, description?: string|null }} job
 * @param {{ targets: string[], skills: Set<string> }} candidate
 * @returns {JobMatch|null} null when there is nothing to compare (no title words and no JD skills).
 */
export function matchJob(job, { targets, skills }) {
  const t = titleScore(job.title, targets);
  const jdSkills = job.description ? [...extractSkills(job.description)] : [];
  const useSkills = jdSkills.length >= MIN_JD_SKILLS && skills.size > 0;
  const matched = useSkills ? jdSkills.filter((s) => skills.has(s)).sort() : [];
  const missing = useSkills ? jdSkills.filter((s) => !skills.has(s)).sort() : [];
  const s = useSkills ? matched.length / jdSkills.length : null;
  if (t === null && s === null) return null;

  const score = s === null
    ? Math.round((t ?? 0) * TITLE_ONLY_MAX)
    : Math.round(((t ?? 0) * TITLE_WEIGHT + s * SKILL_WEIGHT) * 100);
  return {
    level: levelFor(score),
    score,
    basis: s === null ? 'title' : 'skills',
    title: t === null ? null : Math.round(t * 100),
    skills: s === null ? null : Math.round(s * 100),
    matched,
    missing,
  };
}
