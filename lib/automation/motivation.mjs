import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { escapeHtml } from '../../web/src/lib/cv-studio/html-blocks.mjs';
import { cvBundleDigest, digest, staleSteps } from './recovery.mjs';

// Match the whole original question, not a "why" substring or an employer
// supplied hint. No unrecognized modifiers, combined questions or other jobs.
function asksWhy(item, company, role) {
  if (!item.complete || !['text', 'textarea'].includes(item.type) || item.hints.length
      || item.question !== item.canonical || ![company, role].every(name =>
        /^[\p{L}\p{N}][\p{L}\p{N} .&'’()+-]{0,119}$/u.test(name))) return false;
  const q = item.question.toLowerCase().replace(/ *[?？]$/, '');
  const employer = company.toLowerCase();
  const position = role.toLowerCase();
  return ['us', employer, 'this company', 'our company'].some(name => [
    `why ${name}`, `why join ${name}`, `why do you want to join ${name}`,
    `why are you interested in joining ${name}`, `why would you like to join ${name}`,
    `why do you want to work for ${name}`, `why do you want to work at ${name}`,
    `why are you interested in working at ${name}`,
  ].includes(q)) || [
    `why are you interested in the ${position} role at ${employer}`,
    `why do you want to join ${employer} as a ${position}`,
    `why do you want to join ${employer} as an ${position}`,
    '為什麼想加入我們', '為什麼想加入這家公司', `為什麼想加入${employer}`,
  ].includes(q);
}

function motivation(text, company, role) {
  if (typeof text !== 'string') return false;
  const openings = [
    `I am interested in the ${role} role at ${company}`,
    ...['', 'a ', 'an ', 'the '].flatMap(article => [
      `I want to join ${company} as ${article}${role}`,
      `I want to work at ${company} as ${article}${role}`,
    ]),
  ];
  return openings.some(prefix => text.startsWith(prefix)
    && /^ because I (?:enjoy|love|value|care about|am passionate about|want to|hope to) [\p{L}][\p{L} '-]{2,180}\.$/u
      .test(text.slice(prefix.length)))
    || [`我想加入${company}擔任${role}`, `我想在${company}擔任${role}`].some(prefix =>
      text.startsWith(prefix) && /^，因為我(?:喜歡|重視|希望|想要)[\p{L} ]{3,100}。$/u.test(text.slice(prefix.length)));
}

// Only the initial T05 citations are available. A review can remove or
// replace a paragraph, so the citation alone is never evidence of inclusion.
function approvedClaim(dataRoot, state, company, role) {
  const { cv, review } = state.verified;
  if (!cv.bundle_sha256 || !review.approved || review.pdf_sha256 !== cv.pdf_sha256) return null;
  const read = name => {
    const path = join(dataRoot, name);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Unsafe CV artifact');
    return readFileSync(path, 'utf8');
  };
  const { claims } = JSON.parse(read(`data/automation/.cv-${state.job_id}.json`));
  const html = read(state.expected.pdf.replace(/\.pdf$/, '.html'));
  const matches = claims.filter(c => ['resume.md', 'article-digest.md'].includes(c.source)
    && motivation(c.text, company, role) && html.includes(`<p>${escapeHtml(c.text)}</p>`));
  return matches.length === 1 ? matches[0] : null;
}

/** Trusted native discovery only, after inspectArtifacts has verified the
 * report, CV bundle and approval. T06 still checks the exact cited line. */
export function proposeMotivation({ dataRoot, state, item, company, role, readInputs, isAuthorized }) {
  if (!asksWhy(item, company, role)) return null;
  try {
    const claim = approvedClaim(dataRoot, state, company, role);
    if (!claim) return null;
    const { job_id, inputs } = state;
    return {
      draft: { answer: claim.text, claims: [claim] },
      async verifyDraft({ question, claims: [citation] }) {
        try {
          const current = await readInputs({ dataRoot, job_id });
          if (question !== item.question || citation.source !== claim.source || citation.line !== claim.line
              || citation.text !== claim.text || !isAuthorized()
              || staleSteps(inputs, { jd: inputs.jd, ...current, questions: inputs.questions, answers: inputs.answers }).length
              || cvBundleDigest(dataRoot, state) !== state.verified.cv.bundle_sha256) return null;
          const pdf_sha256 = digest(readFileSync(join(dataRoot, state.expected.pdf)));
          return { verified: true, job_id, pdf_sha256, answer: citation.text, candidate_motivation: true };
        } catch { return null; }
      },
    };
  } catch { return null; }
}
