/**
 * lib/user-layer.mjs — the User Layer of the data contract (DATA_CONTRACT.md).
 *
 * These are the files and directories that belong to the person using
 * career-fetch, never to the code: their CV, profile, tracker, reports and
 * generated output. Tools that need the boundary (backup.mjs, the
 * untrusted-content and no-user-data guards) import it from here instead of
 * re-listing it, so a new user file is declared once.
 *
 * A directory entry ends in `/`. Every other entry names one file.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const USER_PATHS = [
  '.career-ops-web/',
  '.env',
  'resume.md',
  'cv.md', // the pre-rename name of resume.md (legacy installs)
  'config/profile.yml',
  'modes/_profile.md',
  'modes/_custom.md',
  'modes/_brief.md',
  'voice-dna.md',
  'portals.yml',
  'article-digest.md',
  'interview-prep/',
  'documents/',
  'data/',
  'reports/',
  'output/',
  'jds/',
  'writing-samples/',
  'config/plugins.yml',
  'plugins.local/',
  'plugins.lock',
  '.claude/settings.local.json',
  '.claude/hooks/',
];

// Extra user-owned paths declared outside this file: one repo-relative path
// per line, `#` comments, trailing `/` for a directory. Gitignored. Absent
// file means no extra paths.
export const LOCAL_PATHS_FILE = 'config/local-paths.txt';

/**
 * Parse a declaration file's contents into a de-duplicated path list.
 * Tolerant of CRLF so a Windows-edited file does not miss every match.
 * @param {string} text
 * @returns {string[]}
 */
export function parseLocalPaths(text) {
  const seen = new Set();
  for (const rawLine of String(text).split('\n')) {
    const line = rawLine.replace(/\r$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    seen.add(line);
  }
  return [...seen];
}

/**
 * Read and validate `config/local-paths.txt` under `root`.
 * Refuses anything ambiguous (absolute paths, `..`, backslashes, `.` or empty
 * segments) rather than guessing, naming the offending entry.
 * @param {string} root
 * @returns {string[]} Extra user-layer paths not already covered by USER_PATHS.
 */
export function localUserPaths(root) {
  const file = join(root, LOCAL_PATHS_FILE);
  if (!existsSync(file)) return [];
  const declared = parseLocalPaths(readFileSync(file, 'utf-8'));
  const reject = (path, why) => {
    throw new Error(`${LOCAL_PATHS_FILE}: refusing "${path}" — ${why}`);
  };
  for (const path of declared) {
    if (path === LOCAL_PATHS_FILE) reject(path, 'the declaration file cannot list itself');
    if (path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\')) {
      reject(path, 'paths must be repo-relative, not absolute');
    }
    if (path.split(/[\\/]/).includes('..')) reject(path, 'paths must stay inside the repo');
    if (path.includes('\\')) reject(path, 'paths use forward slashes');
    const segments = (path.endsWith('/') ? path.slice(0, -1) : path).split('/');
    if (segments.includes('')) reject(path, 'paths must not contain an empty segment');
    if (segments.includes('.')) reject(path, 'paths must be written plainly, with no "." segment');
  }
  return declared.filter((path) => !USER_PATHS.some((userPath) => covers(userPath, path)));
}

function covers(userPath, declaration) {
  const u = userPath.replace(/\/$/, '').split('/');
  const d = declaration.replace(/\/$/, '').split('/');
  if (userPath.endsWith('/')) return u.length <= d.length && u.every((s, i) => s === d[i]);
  return u.length === d.length && u.every((s, i) => s === d[i]);
}

/** USER_PATHS plus whatever `config/local-paths.txt` adds. */
export function effectiveUserPaths(root) {
  return [...USER_PATHS, ...localUserPaths(root)];
}

const normalizeRepoPath = (value) => String(value || '').replace(/\\/g, '/').replace(/^\.\//, '');

// Per-application generated CVs/cover letters saved directly under templates/
// (templates/cv-{candidate}-{company}.html). Every shipped template is named
// cv-template* or cover-letter-template*, so the basename tells them apart.
const GENERATED_CV_ARTIFACT_RE = /^templates\/cv-(?!template(?:[.-]|$))[^/]+\.html$/;
const GENERATED_COVER_ARTIFACT_RE = /^templates\/cover-(?!letter-template(?:[.-]|$))[^/]+\.html$/;

/** Is `file` a generated per-application artifact under templates/? */
export function isGeneratedTemplateArtifact(file) {
  const normalized = normalizeRepoPath(file);
  return GENERATED_CV_ARTIFACT_RE.test(normalized) || GENERATED_COVER_ARTIFACT_RE.test(normalized);
}

// A user-authored named template variant, per cv-templates.mjs's naming
// convention: templates/[pack/]<cv-template|cover-letter-template>.<name>.<html|tex>.
const TEMPLATE_VARIANT_RE = /^templates\/(?:[^/]+\/)?(cv-template|cover-letter-template)\.([a-z0-9-]+)\.(html|tex)$/;
const TEMPLATE_VARIANT_KIND = { 'cv-template': 'cv', 'cover-letter-template': 'cover' };

/**
 * Is `file` a named template variant that config/profile.yml selects?
 * @param {string} file - repo-relative path.
 * @param {{cv?: string|string[], cover?: string|string[]}} configuredVariants
 */
export function isUserConfiguredTemplateVariant(file, configuredVariants = {}) {
  const match = normalizeRepoPath(file).match(TEMPLATE_VARIANT_RE);
  if (!match) return false;
  const kind = TEMPLATE_VARIANT_KIND[match[1]];
  const name = match[2];
  const configured = [configuredVariants?.[kind]].flat();
  // "standard" resolves to the base template, so a leftover *.standard.* file is inactive.
  return configured.some((candidate) => Boolean(candidate) && candidate !== 'standard' && candidate === name);
}
