// Intake-only proposals. Neither the proposals nor their evidence are application inputs.
import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { parseCv } from '../../career-profile.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const section = /^(?:work experience|professional experience|experience|employment(?: history)?|work history|projects?|selected projects|portfolio|education|skills|technical skills|summary|certifications|工作經歷|工作經驗|經歷|專案|專案經驗)$/i;
const bullet = /^(?:[-*+•▪]|\d+[.)])\s+/;
const date = /(?:19|20)\d{2}(?:[./年-]\d{1,2}(?!\d)月?)?/g;
const monthYear = /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(?:19|20)\d{2}\b/i;
const number = /[+-]?\d+(?:[.,]\d+)*%?/g;

export function isResumeSource(path) {
  return (!path.includes('/') || /^(?:resume|cv|linkedin)\//.test(path))
    && ['.md', '.txt', '.pdf'].includes(extname(path).toLowerCase());
}

function sourceLines({ path, text }) {
  const pdf = extname(path).toLowerCase() === '.pdf';
  const pages = pdf ? text.split('\f') : [text];
  const lines = [];
  for (const [page, body] of pages.entries()) {
    for (const [line, quote] of body.split(/\r\n?|\n/).entries()) {
      lines.push({ source: `documents/${path}`, ...(pdf ? { page: page + 1 } : {}), line: line + 1, quote });
    }
  }
  return lines;
}

// Use the Master Profile parser for section/entry hints, NOT its normalized
// IDs or deduplicated facts. Walk the originals again so e.g. Go and GO, two
// occurrences of one line, and unrecognized layouts all survive the preview.
function blocksOf(source) {
  const lines = sourceLines(source);
  const markdown = lines.map(({ quote }) => {
    const value = quote.trim();
    if (section.test(value)) return `## ${value}`;
    return quote.replace(/^(\s*)[•▪]\s+/, '$1- ');
  });
  const profile = parseCv(markdown.join('\n'), source.path);
  const hints = new Map();
  for (const [kind, entries] of Object.entries(profile)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      hints.set(entry.evidence.line, { kind, entry: !!entry.facts });
      for (const fact of entry.facts ?? []) hints.set(fact.evidence.line, { kind });
    }
  }
  const blocks = [];
  let heading = '';
  let parents = [];
  let block;
  for (const [index, evidence] of lines.entries()) {
    const value = evidence.quote.trim();
    if (!value) continue;
    const title = markdown[index].trim().match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (title && section.test(title[2])) {
      heading = evidence.quote;
      parents = [];
      block = null;
      continue;
    }
    const { kind, entry } = hints.get(index + 1) ?? {};
    const detail = !entry && bullet.test(value);
    if (title) parents = parents.filter(parent => parent.depth < title[1].length);
    // A heading may have separate title and period lines before its bullets.
    // A plain-text CV often starts the next job with an unmarked line.
    const period = /^(?:19|20)\d{2}\s*[-–—]\s*(?:present|current|now|至今|迄今)$/i.test(value);
    const roleLine = !detail && !period && (/[|｜]/.test(value) || (!monthYear.test(value) && /(?:19|20)\d{2}/.test(value)))
      && /\p{L}/u.test(value);
    if (!block || title || (entry && bullet.test(value)) || (!detail && block.hasBullets)
        || (roleLine && block.hasRoleLine) || (kind && block.kind && kind !== block.kind)) {
      block = { heading, parents: parents.map(parent => parent.quote), kind, header: [], lines: [], hasBullets: false };
      blocks.push(block);
    }
    if (roleLine) block.hasRoleLine = true;
    if (title) parents.push({ depth: title[1].length, quote: evidence.quote });
    block.kind ??= kind;
    if (detail) block.hasBullets = true;
    else block.header.push(evidence.quote);
    block.lines.push(evidence);
  }
  return blocks;
}

// These are review hints, never entity keys. Group by shared anchors instead
// of comparing every possible pair in a long export.
function comparisons(blocks) {
  const anchors = new Map();
  function add(key, block) {
    if (!anchors.has(key)) anchors.set(key, new Set());
    anchors.get(key).add(block);
  }
  for (const block of blocks) {
    const label = block.header.join('|').replace(/[#*]/g, '').toLowerCase();
    const dates = label.match(date) ?? [];
    if (dates.length) add(`period:${dates.join('/')}`, block);
    for (const part of label.split(/[|｜—–,]| - | at | @ /)) {
      const name = part.replace(date, '').trim();
      if (/\p{L}/u.test(name)) add(`label:${name}`, block);
    }
    for (const quote of block.lines) {
      const key = quote.trim().replace(bullet, '').replace(number, '#').toLowerCase();
      if (/\p{L}/u.test(key)) add(`claim:${key}`, block);
      for (const metric of quote.match(/\d+(?:[.,]\d+)?%/g) ?? []) add(`metric:${metric}`, block);
    }
  }
  const groups = new Map();
  for (const matches of anchors.values()) {
    if (matches.size < 2) continue;
    const rows = [...matches];
    const ids = rows.map(row => row.id);
    const key = ids.join(',');
    if (groups.has(key)) continue;
    const differs = fn => new Set(rows.map(fn)).size > 1;
    const check = [];
    if (differs(row => row.header.join(' ').match(date)?.join('/') ?? '')) check.push('dates');
    if (differs(row => row.header.join(' ').replace(date, '#'))) check.push('title-or-name');
    if (differs(row => row.lines.join(' ').replace(date, '').match(number)?.join('/') ?? '')) check.push('numbers');
    groups.set(key, { blocks: ids, check: check.length ? check : ['possible-duplicate'] });
  }
  return [...groups.values()];
}

export class ReviewError extends Error {}

/** Accept extracted intake sources, never files or model-produced facts. */
export function reviewIntake(sources, recorded = {}) {
  const blocks = new Map();
  const errors = [];
  const items = new Map();
  const alreadyMerged = new Set(Object.keys(recorded));
  for (const source of sources) {
    if (source.path === '(root)' || source.path.endsWith('/')) {
      errors.push({ path: source.path, reason: source.reason });
      continue;
    }
    if (!isResumeSource(source.path)) continue;
    if (!source.text?.trim()) {
      errors.push({ path: source.path, reason: source.reason || 'No text extracted; check for an image-only PDF.' });
      continue;
    }
    const fingerprint = createHash('sha256').update(source.text).digest('hex');
    for (const { heading, parents, kind, header, lines } of blocksOf(source)) {
      const context = digest([heading, parents, header]);
      const quotes = lines.map(line => line.quote);
      const id = digest([context, quotes]);
      if (!blocks.has(id)) {
        blocks.set(id, { id, kind: kind ?? 'unclassified', header: [...parents, ...header], lines: quotes, keys: new Set() });
      }
      for (const evidence of lines) {
        const key = digest([context, evidence.quote]);
        if (source.status === 'ingested') alreadyMerged.add(key);
        if (!items.has(key)) items.set(key, { key, evidence: [] });
        items.get(key).evidence.push({ ...evidence, sha256: fingerprint });
        blocks.get(id).keys.add(key);
      }
    }
  }
  const pending = [];
  for (const [key, item] of items) {
    if (alreadyMerged.has(key)) continue;
    // The selection token binds the reviewed locations AND document revisions.
    // The durable key deliberately does not: moving a line isn't a new fact.
    item.id = digest([key, item.evidence]);
    pending.push(item);
  }
  const rows = [...blocks.values()].filter(row => [...row.keys].some(key => !alreadyMerged.has(key)));
  return {
    errors,
    items: pending,
    blocks: rows.map(({ id, kind, keys }) => ({
      id, kind, items: [...keys].map(key => items.get(key).id).filter(Boolean),
    })),
    comparisons: comparisons(rows),
  };
}

/** Reconstruct a selection from a fresh scan. No free-form text, implied
 * parent approval, stale token, or blanket "all" may enter the hand-off. */
export function confirmedIntake(review, ids) {
  const pending = new Map(review.items.map(item => [item.id, item]));
  if (!Array.isArray(ids) || !ids.length || ids.some(id => !pending.has(id))) {
    throw new ReviewError('Select only current, unrecorded IDs from --review. No items confirmed.');
  }
  return [...new Set(ids)].map(id => pending.get(id));
}
