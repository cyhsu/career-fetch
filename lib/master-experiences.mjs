import { createHash } from 'node:crypto';
import { experienceSource, parseCv } from '../career-profile.mjs';
import { extractSkills } from '../skill-extract.mjs';
import { extractStrippedJdSection } from '../check-jd-archive.mjs';
import { guard } from '../posting-guard.mjs';

const normalize = text => text.normalize('NFKC').trim().replace(/\s+/g, ' ');

// Keep source locations in the same atomic save as the approved block. If
// the user edits it later, do not attribute the new wording to the old file.
function origin(entry, section, facts, previousLine) {
  const { source, line } = entry.evidence;
  const factLines = entry.facts.map(f => f.evidence.line);
  const digest = createHash('sha256').update(JSON.stringify([section, entry.label, facts])).digest('hex');
  const note = previousLine?.trim().match(experienceSource);
  if (note && note[3] === digest) {
    const [heading, ...lines] = note[2].split(',').map(Number);
    if (lines.length === facts.length && [heading, ...lines].every(Number.isSafeInteger)) {
      try {
        return { source: decodeURIComponent(note[1]), line: heading, factLines: lines };
      } catch {
        // A malformed comment cannot establish provenance.
      }
    }
  }
  const name = encodeURIComponent(source).replaceAll('-', '%2D');
  return { source, line, factLines,
    sourceNote: `<!-- career-fetch-source ${name}:${[line, ...factLines].join(',')} ${digest} -->` };
}

// A label alone cannot identify a role. Collapse only identical sets of facts.
export function experiencePreview(resume, files) {
  const seen = new Set();
  function entries(content, source, current = false) {
    const cv = parseCv(content, source, { deduplicate: false });
    const lines = content.split(/\r\n?|\n/);
    const parents = [];
    const labels = new Map();
    for (const [index, line] of lines.entries()) {
      const heading = line.match(/^(#{1,6})\s+(.+?)\s*$/);
      if (!heading) continue;
      const level = heading[1].length;
      parents.length = Math.min(parents.length, level);
      if (level > 3) labels.set(index + 1, parents.slice(3).filter(Boolean));
      parents[level] = heading[2];
    }
    return ['experiences', 'projects'].flatMap(section => cv[section].map(original => {
      const context = labels.get(original.evidence.line);
      const entry = context?.length ? { ...original, label: [...context, original.label].join(' — ') } : original;
      const facts = entry.facts.map(f => f.evidence.quote);
      const key = JSON.stringify([section, normalize(entry.label), facts.map(normalize).sort()]);
      const duplicate = seen.has(key);
      seen.add(key);
      return {
        section, label: entry.label, facts, duplicate, resumeLine: entry.evidence.line,
        ...origin(entry, section, facts, current ? lines[entry.evidence.line - 2] : undefined),
        skills: [...extractSkills([entry.label, ...facts].join('\n'))],
      };
    })).sort((a, b) => a.resumeLine - b.resumeLine);
  }
  const current = entries(resume, 'resume.md', true);
  const proposals = files.map(file => ({ name: file.name, entries: entries(file.content, file.name) }));
  return { current, proposals };
}

export function reportEvidence(resume, report) {
  const jd = extractStrippedJdSection(report);
  if (!jd) return null;
  const required = extractSkills(guard(jd).clean);
  if (!required.size) return null;
  const missing = new Set(required);
  const matches = [];
  const cv = parseCv(resume, 'resume.md', { deduplicate: false });
  for (const entry of [...cv.experiences, ...cv.projects]) {
    const seen = new Set();
    for (const { evidence } of [...entry.facts, entry]) {
      for (const skill of extractSkills(evidence.quote)) {
        if (!required.has(skill) || seen.has(skill)) continue;
        seen.add(skill);
        missing.delete(skill);
        matches.push({ skill, label: entry.label, line: evidence.line, quote: evidence.quote });
      }
    }
  }
  return { matches, missing: [...missing], total: required.size };
}
