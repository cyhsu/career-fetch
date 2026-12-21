/**
 * Shared T05/T06 gate. Pass one complete assertion per citation, not a model's
 * description of what the source allegedly says. Only `allowed` is draft input.
 * Pending items are a view of the bank, never answers or per-job copies.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { isPluginInstallCopy } from '../../path-resolver.mjs';
import { extractClaims, parseStoryBlocks } from '../../story-provenance-check.mjs';
import { writeFileAtomic } from '../../tracker-utils.mjs';
import { acquireDirLock, releaseOrWarn } from '../dir-lock.mjs';
import { STORY_FIELDS } from '../story-bank.mjs';
import { loadYaml } from '../yaml-document.mjs';

const run = promisify(execFile);
const checker = fileURLToPath(new URL('../../story-provenance-check.mjs', import.meta.url));
// Evidence source IDs use '/' on every platform; file access is rooted at the supplied dataRoot.
export const STORY_BANK_SOURCE = posix.join('interview-prep', 'story-bank.md');
const primary = ['resume.md', 'article-digest.md', 'config/profile.yml', 'modes/_profile.md'];
const authorSources = ['resume.md', 'article-digest.md'];
const fields = new Set(['situation', 'task', 'action', 'result', 'reflection'].flatMap(k => STORY_FIELDS[k]));
const hash = value => createHash('sha256').update(value).digest('hex');
const lines = text => text.split(/\r?\n/);
const label = /^[ \t]*(?:[-*+>][ \t]+)?\*\*([^:*]+):\*\*[ \t]*(.*)$/;
const creation = 'authored|created|built|developed|invented|wrote|published|implemented|founded|designed|made|coded|open[- ]sourced';
const attribution = '(?:co[- ]?)?(?:author|creator|maker|developer|founder|inventor|designer|originator|builder|architect|coder)';
const role = `(?:(?:sole|only|original|lead|primary|principal|main|initial|first)\\s+){0,2}${attribution}`;
const creationZh = '開發|开发|撰寫|撰写|編寫|编写|建立|創建|创建|原創|原创|創作|创作|打造|建置|自製|自制|製作|制作|設計|设计|研發|研发|發明|发明';
const passive = `\\b(?:written|${creation})\\s+by\\s+me\\b|由(?:我|本人)(?:${creationZh})`;
const roleZh = `(?:原?作者|[創创](?:始人|[辦办]人)|(?:${creationZh})[者人])`;
// Detection is intentionally broader than attribution. A reference to someone
// else's work must not become evidence that the candidate made it.
const author = new RegExp([
  `\\b(?:co[- ]?)?(?:${creation}|author|creator)\\b`,
  `\\b${attribution}s?\\s+(?:of|behind|for)\\b`, `['’]s\\s+${role}\\b`,
  roleZh, creationZh, passive,
].join('|'), 'iu');
const explicitAuthor = new RegExp(`^(?:${[
  `\\S+(?:\\s+(?:was|is)\\s+|\\s*)(?:${passive})[.!。]?$`,
  `(?:I )?(?:co[- ]?)?(?:${creation}) \\S`,
  `(?:I(?: am| was|['’]m) )?(?:the |a |an )?${role}\\s+(?:of|behind)\\s+\\S`,
  `I(?: am| was|['’]m) \\S+['’]s\\s+${role}[.!]?$`,
  `(?:我|本人)?(?:${creationZh})(?!者)\\s*\\S`,
  `(?:我|本人)[是為为]\\s*[^。！？]+的\\s*(?:共同|唯一|主要|首席|獨立|独立)?${roleZh}[。！.]?$`,
].join('|')})`, 'iu');

function rootOf(dataRoot) {
  if (!isAbsolute(dataRoot)) throw new Error('Explicit absolute dataRoot required');
  const root = realpathSync(dataRoot);
  if (isPluginInstallCopy(root)) throw new Error('Unsafe evidence root');
  return root;
}

// Only callers below choose a path; refuse indirect references out of the root.
function read(root, source) {
  const parts = source.split('/');
  let path = root;
  for (const [i, name] of parts.entries()) {
    path = join(path, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return null;
    if (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) {
      throw new Error('Unsafe evidence source');
    }
  }
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path));
}

function primaryReader(root) {
  const cache = new Map();
  return source => {
    if (!primary.includes(source) && !(typeof source === 'string' &&
      /^writing-samples\/[^./\\:\0][^/\\:\0]*\.(?:md|txt)$/u.test(source))) return [];
    if (!cache.has(source)) {
      const text = read(root, source) ?? '';
      if (source === 'config/profile.yml') loadYaml(text);
      const version = hash(text);
      const visible = text.replace(/<!--[\s\S]*?(?:--!?>|$)/g, m => m.replace(/[^\n]+/g, '<!--'));
      let fence, section;
      const items = lines(visible).map((quote, i) => {
        if (quote.includes('<!--')) return null;
        if (source === 'config/profile.yml') {
          if (/^\w/.test(quote)) section = quote.split(':')[0];
          if (!['candidate', 'narrative', 'location'].includes(section)
            || /(?:password|secret|token|api[_-]?key)\s*:/i.test(quote)) return null;
        }
        const mark = quote.trimStart().match(/^(`{3,}|~{3,})/)?.[0];
        if (fence) {
          if (mark?.startsWith(fence) && quote.trim() === mark) fence = null;
          return null;
        }
        if (mark) { fence = mark; return null; }
        const text = quote.trim().replace(/^[-*+•]\s+/, '');
        return !text || /^[#>]|^<!--/.test(text) ? null : { source, line: i + 1, quote, text, version };
      });
      cache.set(source, items);
    }
    return cache.get(source);
  };
}

function confirmed(marker) {
  if (marker === 'source: resume.md') return true;
  const day = /^user-stated (\d{4}-\d{2}-\d{2})$/.exec(marker)?.[1];
  return day && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day)
    && day <= new Date().toISOString().slice(0, 10);
}

// The CLI can exit 0 even with a missing file or no matching patterns. Its
// heuristic "existing" is never itself sufficient to approve an assertion.
async function summary(root, entries) {
  const count = entries.reduce((n, entry) => n + extractClaims(entry.body).length, 0);
  try {
    const { stdout } = await run(process.execPath, [checker, '--summary',
      '--story-bank', join(root, STORY_BANK_SOURCE), '--cv', join(root, 'resume.md')],
    { timeout: 10_000, maxBuffer: 2_000_000, env: { ...process.env, CAREER_OPS_ROOT: root } });
    return count > 0 && /^Story Provenance Check$/m.test(stdout)
      && stdout.match(/^Claims checked: (\d+)$/m)?.[1] === String(count)
      && !stdout.includes('LOW CONFIDENCE:');
  } catch {
    return false;
  }
}

function fingerprint(title, origin, assertions) {
  return hash(JSON.stringify([title, origin, assertions.map(({ field, text }) => [field, text])]));
}

function storyAt(entry, end, raw) {
  const assertions = [];
  const metadata = new Map();
  let invalid = !entry.valid;
  let denied = entry.provenance === 'user-cannot-confirm';
  for (let i = entry.line; i < end; i++) {
    const row = raw[i];
    if (!row.trim() || /^#{1,2} /.test(row)) continue;
    const match = label.exec(row);
    if (!match || /<!--|--!?>|[\r\u2028\u2029]/u.test(row)) { invalid = true; continue; }
    const field = match[1];
    const text = match[2].trim();
    if (field.toLowerCase() === 'provenance' && text.toLowerCase() === 'user-cannot-confirm') denied = true;
    if (fields.has(field) && text) assertions.push({ field, line: i + 1, text });
    else if (['Provenance', 'Evidence digest', 'Evidence narrative only', 'Source', 'Best for questions about'].includes(field)) {
      if (metadata.has(field)) invalid = true;
      metadata.set(field, { line: i + 1, text });
    } else invalid = true;
  }
  const title = raw[entry.line - 1].slice(4).trim();
  const origin = metadata.get('Source')?.text ?? '';
  const digest = fingerprint(title, origin, assertions);
  const stamp = metadata.get('Evidence digest')?.text;
  const marker = metadata.get('Provenance')?.text.toLowerCase() ?? null;
  if (marker !== entry.provenance || !assertions.length || /<!--|--!?>/u.test(title)) invalid = true;
  const narrative = metadata.has('Evidence narrative only');
  const trusted = confirmed(marker) && (stamp === undefined || stamp === digest);
  return { title, origin, line: entry.line, assertions, metadata, denied, narrative, invalid, trusted, marker, digest };
}

async function scan(root, sources) {
  const original = read(root, STORY_BANK_SOURCE);
  if (original === null) return { pending: [], stories: [], error: null };
  const entries = parseStoryBlocks(original);
  const blocks = entries.filter(e => e.kind === 'story');
  const raw = lines(original);
  if (raw.some(line => line.includes('\r'))) throw new Error('Invalid line endings');
  const stories = blocks.map((entry, i) => {
    const end = (blocks[i + 1]?.line ?? raw.length + 1) - 1;
    const story = storyAt(entry, end, raw);
    // A field below a heading/table is not part of the story. Never let
    // an earlier confirming marker (or an edit here) vouch for the cut text.
    if (entries.some(e => e.kind !== 'story' && e.line > entry.line && e.line <= end)) story.invalid = true;
    return story;
  });
  const resume = read(root, 'resume.md');
  const checked = await summary(root, entries) && Boolean(resume?.trim());
  if (read(root, STORY_BANK_SOURCE) !== original || read(root, 'resume.md') !== resume) fail('stale_evidence');
  const invalid = !stories.length || stories.some(s => s.invalid) || blocks.length !== entries.length;
  const version = hash(original);
  const pending = new Map();
  const denied = new Set(stories.filter(s => s.denied).map(s => s.digest));
  const traces = new Map();
  for (const story of stories) {
    story.denied = denied.has(story.digest);
    if (story.denied || story.narrative || story.invalid) continue;
    for (const item of story.assertions) {
      if (story.marker === null || (story.trusted && author.test(item.text))) {
        if (!traces.has(item.text)) {
          const files = author.test(item.text) ? authorSources : primary;
          for (const source of files) {
            const match = sources(source).find(p => p?.text === item.text);
            if (match) { traces.set(item.text, match); break; }
          }
        }
        item.trace = traces.get(item.text);
      }
    }
    if (checked && (story.trusted || story.assertions.every(a => a.trace))) continue;
    story.id = hash(`${version}:${story.digest}`);
    const duplicate = pending.get(story.id);
    if (duplicate) duplicate.alsoAt.push(story.line);
    else pending.set(story.id, {
      id: story.id, title: story.title, source: STORY_BANK_SOURCE, line: story.line, alsoAt: [], origin: story.origin, checked,
      assertions: story.assertions.map(({ field, line, text }) => ({ field, line, text })),
    });
  }
  return { original, raw, version, pending: [...pending.values()], stories, checked,
    error: invalid ? 'invalid_story' : checked ? null : 'check_failed' };
}

/** One item per story, shared across consumers and jobs. No disk writes. */
export async function listPendingEvidence({ dataRoot }) {
  const root = rootOf(dataRoot);
  const { pending, error } = await scan(root, primaryReader(root));
  return { pending, error };
}

/**
 * claims: [{source, line (1-based), text, kind?: 'fact' | 'authorship'}].
 * A story quote is the full field value; a primary quote may omit a bullet.
 * Refuse ungrounded rewrites, even if they share all the same numbers.
 */
export async function checkEvidence({ dataRoot, consumer, claims }) {
  if (!['cv', 'answer'].includes(consumer) || !Array.isArray(claims)) throw new TypeError('Invalid evidence request');
  const root = rootOf(dataRoot);
  const sources = primaryReader(root);
  const snapshot = claims.some(c => c?.source === STORY_BANK_SOURCE) ? await scan(root, sources) : null;
  const allowed = [], blocked = [], pending = new Map();
  for (const [index, claim] of claims.entries()) {
    const { text, line, source, kind = 'fact' } = claim ?? {};
    const reject = (reason, details = {}) => blocked.push({ index, reason, ...details });
    if (!Number.isSafeInteger(line) || line < 1 || typeof text !== 'string' || !text.trim()
      || !['authorship', 'fact'].includes(kind)) { reject('invalid_claim'); continue; }
    const authorship = kind === 'authorship' || author.test(text);
    let citation;
    if (source === STORY_BANK_SOURCE) {
      const story = snapshot.stories.find(s => s.assertions.some(a => a.line === line));
      const item = story?.assertions.find(a => a.line === line);
      if (item?.text !== text || story.invalid) { reject('untraced'); continue; }
      if (story.denied || story.narrative) { reject('narrative_only'); continue; }
      if (!snapshot.checked || (!story.trusted && !item.trace)) {
        const request = snapshot.pending.find(p => p.id === story.id);
        if (request) pending.set(request.id, request);
        reject(snapshot.checked ? 'unverified' : 'check_failed', { pending_id: story.id });
        continue;
      }
      citation = item.trace ?? { text, source, line, quote: snapshot.raw[line - 1],
        version: snapshot.version, provenance: story.marker };
    } else citation = sources(source)[line - 1];
    if (citation?.text !== text) { reject('untraced'); continue; }
    if (authorship && !(authorSources.includes(citation.source) && explicitAuthor.test(text))) {
      reject('authorship_unproven'); continue;
    }
    allowed.push({ index, ...citation });
  }
  return { ok: allowed.length > 0 && !blocked.length, allowed, blocked, pending: [...pending.values()] };
}

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function edit(snapshot, story, { outcome, corrections }) {
  const { raw, original } = snapshot;
  if (outcome === 'correct') {
    if (!Array.isArray(corrections) || corrections.length !== story.assertions.length) fail('invalid_decision');
    let changed = false;
    for (const [i, item] of story.assertions.entries()) {
      const value = corrections[i];
      if (value === item.text) continue;
      if (typeof value !== 'string' || !/\p{Nd}/u.test(value)
        || JSON.stringify(value.split(/\p{Nd}+(?:[.,]\p{Nd}+)*/u)) !==
          JSON.stringify(item.text.split(/\p{Nd}+(?:[.,]\p{Nd}+)*/u))) {
        fail('invalid_decision');
      }
      const row = raw[item.line - 1];
      raw[item.line - 1] = row.slice(0, row.indexOf(item.text, row.indexOf(':**') + 3)) + value + row.match(/\s*$/)[0];
      item.text = value;
      changed = true;
    }
    if (!changed) fail('invalid_decision');
  }
  const extra = [];
  function set(field, value) {
    const row = `**${field}:** ${value}`;
    const location = story.metadata.get(field);
    if (location) raw[location.line - 1] = row;
    else extra.push(row);
  }
  if (outcome === 'unknown') set('Provenance', 'user-cannot-confirm');
  else if (outcome === 'narrative') {
    set('Provenance', 'derived-unverified');
    set('Evidence narrative only', 'yes');
  } else {
    set('Provenance', `user-stated ${new Date().toISOString().slice(0, 10)}`);
    set('Evidence digest', fingerprint(story.title, story.origin, story.assertions));
  }
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const last = Math.max(story.assertions.at(-1).line, ...[...story.metadata.values()].map(m => m.line)) - 1;
  if (extra.length) raw[last] += eol + extra.join(eol);
}

/** The provenance convention is story-wide: the user reviews all fields together. */
export async function resolveEvidence({ dataRoot, decision }) {
  const { id, outcome, corrections } = decision ?? {};
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)
    || !['confirm', 'correct', 'narrative', 'unknown'].includes(outcome)
    || (outcome !== 'correct' && corrections !== undefined)
    || Object.keys(decision).some(k => !['id', 'outcome', 'corrections'].includes(k))) fail('invalid_decision');
  const root = rootOf(dataRoot);
  if (read(root, STORY_BANK_SOURCE) === null) fail('stale_evidence');
  const path = join(root, STORY_BANK_SOURCE);
  const lock = await acquireDirLock(`${path}.lock`, { timeoutMs: 5000, retryMs: 20, staleMs: 30_000 });
  try {
    const snapshot = await scan(root, primaryReader(root));
    const copies = snapshot.stories.filter(s => s.id === id);
    if (!copies.length || copies.some(s => s.denied || s.narrative)) fail('stale_evidence');
    if (!snapshot.checked && ['confirm', 'correct'].includes(outcome)) fail('check_failed');
    for (const story of copies) edit(snapshot, story, decision);
    const endings = snapshot.original.match(/\r?\n/g) ?? [];
    const next = snapshot.raw.map((row, i) => row + (endings[i] ?? '')).join('');
    if (read(root, STORY_BANK_SOURCE) !== snapshot.original) fail('stale_evidence');
    writeFileAtomic(path, next, { mode: 0o600 });
    return { saved: true };
  } finally {
    releaseOrWarn(lock);
  }
}
