// @ts-check
/**
 * search-keywords.mjs: job-search keywords proposed from the candidate's own
 * experience, in three tiers, plus a ballpark salary range.
 *
 *   core      titles the candidate has held (resume.md job-title lines and
 *             verified master-profile title facts) and the primary
 *             target roles in config/profile.yml.
 *   related   archetype names from profile.yml, and adjacent titles built
 *             from a held title's role word with a different specialty word
 *             the candidate's skills support ("ML Engineer" + Kubernetes →
 *             "Platform Engineer").
 *   stretch   one level up from a held title ("Senior X" → "Staff X"), and
 *             archetypes profile.yml marks `fit: adjacent`.
 *
 * Every keyword traces to a line in the candidate's files; `from` says which.
 * Nothing here writes a file: the Explore page shows the keywords and the
 * user picks the ones to search. A related or stretch keyword is a search
 * term, never a claim that the candidate has done that job.
 *
 * Salary: compensation.minimum and compensation.target_range from
 * profile.yml, read with comp-fields.mjs, as annual USD figures.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadYaml } from './yaml-document.mjs';
import { boldLineText, findExperienceSections, headingText } from './cv-markdown.mjs';
import { parseCompText } from './comp-fields.mjs';
import { extractSkills } from '../skill-extract.mjs';
import { verifiedProfileTexts } from './job-match.mjs';

/** @typedef {'core'|'related'|'stretch'} Tier */
/** @typedef {{ keyword: string, tier: Tier, from: string }} Suggestion */

const ROLE_WORDS = ['engineer', 'developer', 'scientist', 'analyst', 'architect', 'manager', 'designer', 'researcher', 'consultant', 'administrator', 'specialist'];
const LEVEL_UP = /** @type {Record<string,string>} */ ({ junior: '', jr: '', senior: 'Staff', sr: 'Staff', staff: 'Principal', lead: 'Principal' });
const LEVEL_WORDS = /^(?:junior|jr\.?|mid|senior|sr\.?|staff|principal|lead|head of|associate|intern)\s+/i;

// Specialty word → the skills that make it a sensible adjacent search.
const SPECIALTIES = /** @type {Record<string, string[]>} */ ({
  'Backend': ['Go', 'Java', 'Node.js', 'PostgreSQL', 'Python', 'Ruby', 'Rust', 'Kafka', 'GraphQL'],
  'Frontend': ['React', 'TypeScript', 'JavaScript', 'Vue', 'Angular', 'Next.js', 'CSS'],
  'Full Stack': ['React', 'TypeScript', 'Node.js', 'PostgreSQL'],
  'Platform': ['Kubernetes', 'Terraform', 'Docker', 'AWS', 'GCP', 'Azure'],
  'DevOps': ['Kubernetes', 'Terraform', 'Docker', 'CI/CD', 'Ansible'],
  'Site Reliability': ['Kubernetes', 'Prometheus', 'Grafana', 'Terraform'],
  'Data': ['Spark', 'Airflow', 'SQL', 'dbt', 'Snowflake', 'Kafka'],
  'Machine Learning': ['PyTorch', 'TensorFlow', 'scikit-learn', 'Machine Learning'],
  'MLOps': ['MLflow', 'Kubeflow', 'SageMaker', 'Airflow'],
  'AI': ['LLMs', 'LangChain', 'Hugging Face', 'PyTorch'],
  'Mobile': ['Swift', 'Kotlin', 'React Native', 'Flutter', 'iOS', 'Android'],
  'Security': ['Security', 'IAM', 'Cryptography'],
});
/** Two specialty skills the candidate has, at least, before an adjacent title is offered. */
const MIN_SPECIALTY_SKILLS = 2;
const MAX_PER_TIER = 12;

/** @param {unknown} s */
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
/** @param {string} s */
const key = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, ' ').trim();

/**
 * Titles from resume.md: in each Experience section, a whole-bold line
 * (`**Senior ML Engineer / ML Platform Lead**`) or a `####` heading. A slash
 * or " & " splits a combined title into each one.
 * @param {string} resume
 * @returns {string[]}
 */
export function resumeTitles(resume) {
  const out = [];
  for (const section of findExperienceSections(resume)) {
    for (const line of section) {
      const t = boldLineText(line) ?? headingText(line, 4);
      if (!t) continue;
      for (const part of t.split(/\s+\/\s+|\s+&\s+|\s*;\s*/)) {
        const title = clean(part.replace(/\s*[,(|·].*$/, ''));
        if (looksLikeTitle(title)) out.push(title);
      }
    }
  }
  return out;
}

/** A short line naming a role word ("Engineer", "Lead"), not a sentence. */
function looksLikeTitle(text) {
  if (!text || text.length > 60 || /[.!?]$/.test(text) || text.split(/\s+/).length > 7) return false;
  const lower = text.toLowerCase();
  return ROLE_WORDS.some((w) => lower.includes(w)) || /\blead\b/.test(lower);
}

/**
 * Titles in a Master Career Profile: the verified short facts under each
 * experience that read as a job title ("Analyst" under "Acme -- Remote").
 * @param {any} careerProfile
 * @returns {string[]}
 */
export function profileTitles(careerProfile) {
  const out = [];
  for (const e of Array.isArray(careerProfile?.experiences) ? careerProfile.experiences : []) {
    for (const f of Array.isArray(e?.facts) ? e.facts : []) {
      if (f?.review_status === 'verified' && typeof f.text === 'string' && looksLikeTitle(clean(f.text))) out.push(clean(f.text));
    }
  }
  return out;
}

/** "Senior ML Engineer" → { level: "Senior", base: "ML Engineer" } */
function splitLevel(title) {
  const m = title.match(LEVEL_WORDS);
  return m ? { level: m[0].trim(), base: title.slice(m[0].length).trim() } : { level: '', base: title };
}

/** The role word a title ends with ("ML Platform Engineer" → "Engineer"), or null. */
function roleWord(title) {
  const words = title.split(/\s+/);
  const last = words[words.length - 1]?.toLowerCase();
  return last && ROLE_WORDS.includes(last) ? words[words.length - 1] : null;
}

/**
 * @param {{ resume?: string, profile?: any, careerProfile?: any }} input
 *   resume: resume.md text · profile: parsed config/profile.yml ·
 *   careerProfile: parsed data/career-profile.yml
 * @returns {{ suggestions: Suggestion[], skills: string[], salary: { min: number, max: number } | null }}
 */
export function suggestKeywords({ resume = '', profile = null, careerProfile = null } = {}) {
  /** @type {Map<string, Suggestion>} */
  const seen = new Map();
  /** @param {string} keyword @param {Tier} tier @param {string} from */
  const add = (keyword, tier, from) => {
    const k = key(keyword);
    if (!k || seen.has(k)) return;
    seen.set(k, { keyword: clean(keyword), tier, from });
  };

  const held = [
    ...resumeTitles(resume).map((t) => ({ t, from: 'resume.md' })),
    ...profileTitles(careerProfile).map((t) => ({ t, from: 'data/career-profile.yml' })),
  ];
  const roles = profile?.target_roles ?? {};
  const primary = (Array.isArray(roles.primary) ? roles.primary : []).filter((r) => typeof r === 'string');
  const archetypes = (Array.isArray(roles.archetypes) ? roles.archetypes : []).filter((a) => a && typeof a.name === 'string');

  // Core: what they have done and what they said they want.
  for (const r of primary) add(r, 'core', 'config/profile.yml target_roles.primary');
  for (const { t, from } of held) add(splitLevel(t).base, 'core', from);
  for (const a of archetypes) if (a.fit === 'primary') add(a.name, 'core', 'config/profile.yml archetype');

  // Skills the candidate's own text names.
  const texts = [resume, ...verifiedProfileTexts(careerProfile)];
  const skills = new Set();
  for (const t of texts) for (const s of extractSkills(String(t))) skills.add(s);

  // Related: secondary archetypes, then adjacent specialties of a held role word.
  for (const a of archetypes) if (a.fit !== 'primary' && a.fit !== 'adjacent') add(a.name, 'related', 'config/profile.yml archetype');
  const roleWords = new Set(held.map(({ t }) => roleWord(splitLevel(t).base)).filter(Boolean));
  for (const word of roleWords) {
    for (const [specialty, needs] of Object.entries(SPECIALTIES)) {
      const have = needs.filter((s) => skills.has(s));
      if (have.length >= MIN_SPECIALTY_SKILLS) add(`${specialty} ${word}`, 'related', `your skills: ${have.slice(0, 3).join(', ')}`);
    }
  }

  // Stretch: one level up, and adjacent archetypes.
  for (const { t, from } of held) {
    const { level, base } = splitLevel(t);
    const up = LEVEL_UP[level.toLowerCase().replace(/\.$/, '')];
    if (up) add(`${up} ${base}`, 'stretch', `one level above ${t} (${from})`);
  }
  for (const a of archetypes) if (a.fit === 'adjacent') add(a.name, 'stretch', 'config/profile.yml archetype (adjacent)');

  /** @type {Suggestion[]} */
  const suggestions = [];
  for (const tier of /** @type {Tier[]} */ (['core', 'related', 'stretch'])) {
    suggestions.push(...[...seen.values()].filter((s) => s.tier === tier).slice(0, MAX_PER_TIER));
  }

  return { suggestions, skills: [...skills].sort(), salary: salaryRange(profile) };
}

/**
 * Annual USD ballpark from profile.yml: the floor is `compensation.minimum`
 * (else the target range's low end), the ceiling the target range's high end.
 * @param {any} profile
 * @returns {{ min: number, max: number } | null}
 */
export function salaryRange(profile) {
  const comp = profile?.compensation;
  if (!comp || typeof comp !== 'object') return null;
  const read = (v) => {
    const p = typeof v === 'string' ? parseCompText(v) : null;
    return p && p.period === 'year' && (p.currency === 'USD' || !p.currency) ? p : null;
  };
  const target = read(comp.target_range);
  const minimum = read(comp.minimum);
  const min = minimum?.min ?? target?.min ?? null;
  const max = target?.max ?? null;
  if (!min && !max) return null;
  return { min: min ?? 0, max: max && (!min || max >= min) ? max : 0 };
}

/**
 * Read the three files from a data root. Missing files count as empty.
 * @param {string} dataRoot
 * @param {string} profilePath
 */
export function loadKeywordInputs(dataRoot, profilePath) {
  const text = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
  const parse = (s) => { try { return s ? loadYaml(s) : null; } catch { return null; } };
  return {
    resume: text(join(dataRoot, 'resume.md')),
    profile: parse(text(profilePath)),
    careerProfile: parse(text(join(dataRoot, 'data', 'career-profile.yml'))),
  };
}
