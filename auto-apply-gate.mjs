#!/usr/bin/env node
/**
 * auto-apply-gate.mjs — the deterministic gates of the opt-in auto-apply mode (#16).
 *
 * auto-apply is the one mode that clicks Submit without the candidate. It may do
 * that only when this script says the report clears the score floor, today's
 * submissions are under the daily cap, and this report was not auto-submitted
 * before. After the click it records the evidence screenshots.
 *
 *   node auto-apply-gate.mjs check  --report <N|reports/file.md> [--json]
 *   node auto-apply-gate.mjs record --report <N|reports/file.md> --before <png> --after <png> [--json]
 *   node auto-apply-gate.mjs status [--json]
 *
 * Settings (config/profile.yml, both optional):
 *   auto_apply:
 *     min_score: 4.0   # report score must be >= this (0-5)
 *     daily_cap: 30    # auto-submissions per local calendar day
 *
 * Log: {DATA_ROOT}/data/auto-apply-log.jsonl, one JSON object per submission.
 * Evidence: screenshots must live under {DATA_ROOT}/output/diagnostics/auto-apply/.
 *
 * Exit codes: 0 allowed / recorded, 2 blocked by a gate, 1 usage or config error.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'fs';
import { dirname, join, relative, resolve, sep } from 'path';
import { getDataRoot, getProfilePath } from './path-resolver.mjs';
import { readGlobalScore } from './lib/eval-evidence.mjs';
import { localToday } from './lib/local-today.mjs';
import { loadYaml } from './lib/yaml-document.mjs';
import { isMainModule } from './lib/is-main-module.mjs';

export const DEFAULTS = Object.freeze({ min_score: 4.0, daily_cap: 30 });

class GateError extends Error {}

const inside = (child, parent) => {
  const rel = relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !rel.startsWith(sep) && !/^[a-zA-Z]:/.test(rel);
};

/** Read and validate auto_apply settings; a bad value is an error, never a silent default. */
export function loadSettings(profilePath = getProfilePath()) {
  let block;
  if (existsSync(profilePath)) {
    block = (loadYaml(readFileSync(profilePath, 'utf-8')) || {}).auto_apply;
  }
  if (block == null) return { ...DEFAULTS };
  if (typeof block !== 'object' || Array.isArray(block)) throw new GateError('auto_apply in config/profile.yml must be a mapping');
  const settings = { ...DEFAULTS };
  if (block.min_score != null) {
    const v = Number(block.min_score);
    if (!Number.isFinite(v) || v < 0 || v > 5) throw new GateError(`auto_apply.min_score must be a number from 0 to 5, got ${JSON.stringify(block.min_score)}`);
    settings.min_score = v;
  }
  if (block.daily_cap != null) {
    const v = Number(block.daily_cap);
    if (!Number.isInteger(v) || v < 1) throw new GateError(`auto_apply.daily_cap must be a positive whole number, got ${JSON.stringify(block.daily_cap)}`);
    settings.daily_cap = v;
  }
  return settings;
}

/** Resolve a report number or path to an absolute path inside {DATA_ROOT}/reports. */
export function resolveReport(arg, dataRoot = getDataRoot()) {
  if (!arg) throw new GateError('--report is required');
  const reportsDir = resolve(dataRoot, 'reports');
  if (/^\d+$/.test(arg)) {
    const n = String(Number(arg));
    const hits = existsSync(reportsDir)
      ? readdirSync(reportsDir).filter((f) => f.endsWith('.md') && f.match(/^0*(\d+)-/)?.[1] === n)
      : [];
    if (hits.length === 0) throw new GateError(`no report numbered ${arg} in ${reportsDir}`);
    if (hits.length > 1) throw new GateError(`report number ${arg} matches ${hits.length} files; pass the path instead`);
    return join(reportsDir, hits[0]);
  }
  const path = resolve(dataRoot, arg);
  if (!inside(path, reportsDir) || !existsSync(path)) throw new GateError(`report not found inside ${reportsDir}: ${arg}`);
  return path;
}

const logPath = (dataRoot) => join(dataRoot, 'data', 'auto-apply-log.jsonl');

export function readLog(dataRoot = getDataRoot()) {
  const file = logPath(dataRoot);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf-8').split('\n').filter((l) => l.trim()).map((line, i) => {
    try { return JSON.parse(line); } catch { throw new GateError(`${file} line ${i + 1} is not valid JSON`); }
  });
}

/** Every gate this script owns, evaluated together so the caller sees all reasons at once. */
export function check({ report, dataRoot = getDataRoot(), profilePath = getProfilePath(), now = new Date() }) {
  const settings = loadSettings(profilePath);
  const reportPath = resolveReport(report, dataRoot);
  const reportRel = relative(dataRoot, reportPath);
  const score = readGlobalScore(readFileSync(reportPath, 'utf-8'));
  const today = localToday(now);
  const log = readLog(dataRoot);
  const usedToday = log.filter((e) => e.date === today).length;
  const previous = log.find((e) => e.report === reportRel);

  const reasons = [];
  if (score == null) reasons.push(`no **Score:** found in ${reportRel}`);
  else if (score < settings.min_score) reasons.push(`score ${score} is below auto_apply.min_score ${settings.min_score}`);
  if (usedToday >= settings.daily_cap) reasons.push(`daily cap reached: ${usedToday}/${settings.daily_cap} auto-submissions on ${today}`);
  if (previous) reasons.push(`${reportRel} was already auto-submitted on ${previous.date}`);

  return { allowed: reasons.length === 0, reasons, report: reportRel, score, settings, today, usedToday };
}

export function record({ report, before, after, dataRoot = getDataRoot(), now = new Date() }) {
  const reportPath = resolveReport(report, dataRoot);
  const reportRel = relative(dataRoot, reportPath);
  const evidenceDir = resolve(dataRoot, 'output', 'diagnostics', 'auto-apply');
  const shots = {};
  for (const [name, arg] of [['before', before], ['after', after]]) {
    if (!arg) throw new GateError(`--${name} is required`);
    const path = resolve(dataRoot, arg);
    if (!inside(path, evidenceDir)) throw new GateError(`--${name} must be inside ${evidenceDir}`);
    if (!existsSync(path) || !statSync(path).isFile() || statSync(path).size === 0) throw new GateError(`--${name} screenshot missing or empty: ${arg}`);
    shots[name] = relative(dataRoot, path);
  }
  const url = readFileSync(reportPath, 'utf-8').match(/^\*\*URL:\*\*[ \t]*(\S+)/m)?.[1] ?? null;
  const entry = { date: localToday(now), at: now.toISOString(), report: reportRel, url, ...shots };
  const file = logPath(dataRoot);
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(entry)}\n`);
  return entry;
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { command, json: false };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--json') opts.json = true;
    else if (['--report', '--before', '--after'].includes(a)) opts[a.slice(2)] = rest[++i];
    else throw new GateError(`unknown argument: ${a}`);
  }
  return opts;
}

const USAGE = 'usage: node auto-apply-gate.mjs check --report <N|path> | record --report <N|path> --before <png> --after <png> | status  [--json]';

function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE);
    return 0;
  }
  let opts;
  try {
    opts = parseArgs(argv);
    if (opts.command === 'check') {
      const r = check({ report: opts.report });
      if (opts.json) console.log(JSON.stringify(r));
      else if (r.allowed) console.log(`auto-apply allowed: ${r.report} score ${r.score} >= ${r.settings.min_score}; ${r.usedToday}/${r.settings.daily_cap} used today`);
      else console.log(`auto-apply BLOCKED for ${r.report}:\n- ${r.reasons.join('\n- ')}`);
      return r.allowed ? 0 : 2;
    }
    if (opts.command === 'record') {
      const e = record({ report: opts.report, before: opts.before, after: opts.after });
      console.log(opts.json ? JSON.stringify(e) : `recorded auto-submission of ${e.report} on ${e.date}`);
      return 0;
    }
    if (opts.command === 'status') {
      const settings = loadSettings();
      const today = localToday();
      const usedToday = readLog().filter((e) => e.date === today).length;
      const s = { ...settings, today, usedToday };
      console.log(opts.json ? JSON.stringify(s) : `auto-apply: ${usedToday}/${settings.daily_cap} used on ${today}; min score ${settings.min_score}`);
      return 0;
    }
    console.error(USAGE);
    return 1;
  } catch (e) {
    if (!(e instanceof GateError)) throw e;
    console.error(`auto-apply-gate: ${e.message}`);
    return 1;
  }
}

if (isMainModule(import.meta.url)) process.exit(main(process.argv.slice(2)));
