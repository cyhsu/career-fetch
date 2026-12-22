import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { isPluginInstallCopy } from '../../path-resolver.mjs';
import { cvPageBudgetFrom } from '../../theme-style.mjs';
import { getProfilePath } from '../../web/src/lib/core/profile-path.mjs';
import { loadYaml } from '../yaml-document.mjs';
import { collectDomLayout, parsePdfLayout, inspectPdfLayout } from './review-layout.mjs';
import { digest } from './recovery.mjs';

const run = promisify(execFile);
const renderer = fileURLToPath(new URL('../../generate-pdf.mjs', import.meta.url));
const normalized = value => value.normalize('NFC').toLowerCase().replace(/[\s\u00ad\u200b]/gu, '');

export function reviewDirectory(dataRoot) {
  if (!isAbsolute(dataRoot)) throw new Error('An absolute dataRoot is required');
  let dir = realpathSync(dataRoot);
  if (isPluginInstallCopy(dir)) throw new Error('Unsafe review root');
  for (const name of ['data', 'automation', '.cv-reviews']) {
    dir = join(dir, name);
    try { mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (!lstatSync(dir).isDirectory()) throw new Error('Unsafe review directory');
  }
  dir = join(dir, randomUUID());
  mkdirSync(dir, { mode: 0o700 });
  return dir;
}

export function reviewSources(root) {
  if (getProfilePath(root) !== getProfilePath(root, { explicitRoot: true })) {
    throw new Error('The renderer and evidence gate must use the same profile');
  }
  const files = {};
  for (const name of ['resume.md', 'article-digest.md', 'config/profile.yml', 'config/cv-facts.json', 'modes/_profile.md']) {
    let file = root;
    for (const part of name.split('/')) {
      file = join(file, part);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat) break;
      if (file !== join(root, name)) {
        if (!stat.isDirectory()) throw new Error('Unsafe source directory');
      } else {
        if (!stat.isFile() || stat.nlink !== 1) throw new Error('Unsafe source');
        files[name] = readFileSync(file, 'utf8');
      }
    }
  }
  if (!files['resume.md']?.trim()) throw new Error('Missing CV evidence');
  return files;
}

async function pdfLayout(file) {
  const { stdout, stderr } = await run('pdftotext', ['-bbox-layout', file, '-'], {
    timeout: 20_000, maxBuffer: 8_000_000, windowsHide: true,
  });
  if (stderr.trim() || !stdout.includes('</doc>')) throw new Error('Incomplete PDF text');
  return parsePdfLayout(stdout);
}

async function visual(html, pages, paragraphs) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ javaScriptEnabled: false, offline: true, serviceWorkers: 'block' });
    await page.route('**/*', route => route.abort());
    await page.emulateMedia({ media: 'print' });
    await page.setContent(html, { waitUntil: 'load' });
    const margin = await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map(image => image.decode()));
      const probe = document.createElement('div');
      probe.style.width = 'var(--page-margin, 0.6in)';
      document.body.append(probe);
      const width = probe.getBoundingClientRect().width;
      probe.remove();
      return width;
    });
    await page.setViewportSize({ width: Math.floor(pages[0].width * 96 / 72 - 2 * margin),
      height: Math.ceil(pages[0].height * 96 / 72) });
    const geometry = await page.evaluate(collectDomLayout);
    const visible = await page.evaluate(() => document.body.innerText);
    const words = text => text.normalize('NFC').replace(/\s+/gu, ' ').trim();
    const bounds = inspectPdfLayout(pages, geometry.headingPairs);
    const printed = normalized(pages.flatMap(p => p.words.map(w => w.text)).join(' '));
    if (geometry.bodyOverflow || geometry.photoOverlap || geometry.clipped.length || geometry.overflowing.length
      || bounds.clipped.length || bounds.orphanHeadings.length || bounds.missingText.length
      || pages.some(page => !page.words.some(word => word.text.trim()))
      || /[□�\uFB00-\uFB06]/u.test(printed) || !printed
      || (paragraphs && words(visible) !== words(paragraphs.join(' ')))
      || (paragraphs && normalized(paragraphs.join(' ')) !== printed)) {
      throw new Error('Clipped, missing, extra or overflowing PDF content');
    }
  } finally {
    await browser.close();
  }
}

/**
 * A strict render can write a manifest, upload copy or overflow draft even if
 * the CV is never approved. Give each round its own private tracker workspace.
 * For an existing PDF, compare every printed word, page and glyph position.
 */
export async function renderForReview({ directory, sources, html, maxPages, paragraphs, pdf, signal, format }) {
  const profile = cvPageBudgetFrom(loadYaml(sources['config/profile.yml'] ?? '')?.cv);
  if (profile.invalid?.length) throw new Error('Invalid CV page budget');
  maxPages ??= profile.maxPages ?? 2;
  if (!Number.isSafeInteger(maxPages) || maxPages < 1 || !html.trim() || !sources['resume.md']?.trim()) {
    throw new Error('Missing render inputs');
  }
  const input = join(directory, 'cv.html');
  const output = join(directory, 'output', 'cv.pdf');
  mkdirSync(join(directory, 'config'), { mode: 0o700 });
  writeFileSync(input, html, { mode: 0o600, flag: 'wx' });
  const staged = [];
  try {
    for (const name of ['resume.md', 'article-digest.md', 'config/profile.yml', 'config/cv-facts.json']) {
      if (!Object.hasOwn(sources, name)) continue;
      const file = join(directory, name);
      writeFileSync(file, sources[name], { mode: 0o600, flag: 'wx' });
      staged.push(file);
    }
    const env = { ...process.env, CAREER_OPS_ROOT: directory, CAREER_OPS_DATA_DIR: directory,
      CAREER_OPS_PROFILE: '', CAREER_OPS_TRACKER: '', CAREER_OPS_PDF_SHARED: '0' };
    const { stdout } = await run(process.execPath, [renderer, input, output, '--kind=cv',
      `--max-pages=${maxPages}`, '--strict-pages', '--strict-fact-check',
      ...(['letter', 'a4'].includes(format) ? [`--format=${format}`] : [])], {
      cwd: directory, env, windowsHide: true, timeout: 90_000, signal,
    });
    if (!stdout.includes('Fact check passed: cv.html')) throw new Error('No fact check');
  } finally {
    for (const file of staged) unlinkSync(file);
  }
  const hash = digest(readFileSync(output));
  const pages = await pdfLayout(output);
  if (pages.length > maxPages || (pdf && JSON.stringify(pages) !== JSON.stringify(await pdfLayout(pdf)))) {
    throw new Error('Rendered PDF mismatch');
  }
  await visual(html, pages, paragraphs);
  if (digest(readFileSync(output)) !== hash || readFileSync(input, 'utf8') !== html) throw new Error('Stale render');
  // Review the actual printed words, not a regex approximation of the HTML.
  const printed = pages.flatMap(page => {
    const lines = [];
    let previous;
    for (const word of page.words) {
      if (!previous || Math.abs(word.yMin - previous.yMin) > 2) lines.push(word.text);
      else lines[lines.length - 1] += ` ${word.text}`;
      previous = word;
    }
    return lines;
  });
  return { path: output, pdf_sha256: hash, pages: pages.length, printed };
}
