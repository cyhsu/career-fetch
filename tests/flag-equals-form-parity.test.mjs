// tests/flag-equals-form-parity.test.mjs — `--flag=value` must mean the same
// thing as `--flag value` in doctor.mjs and upskill.mjs.
//
// lib/cli-flags.mjs's validateFlags() accepts `--target=<path>` whenever
// `--target` is a declared value flag, but these scripts then read the value
// with `argv.indexOf('--flag')`, which cannot see the `=` form. The value was
// dropped and the default ran, at exit 0:
//   - `doctor.mjs --target=<dir>` diagnosed the current checkout, not <dir>;
//   - `upskill.mjs --url-text=<path>` ran the aggregate map instead;
//   - `upskill.mjs --min-reports=3` used the default threshold of 5.
//
// Every case runs both spellings and asserts they agree, so a fix to one form
// that breaks the other fails here too. Synthetic data only, in a tmpdir.
//
// Auto-discovered by test-all.mjs (tests/**/*.test.mjs) and imported
// in-process, so it must never exit the process itself — only pass()/fail().
import { pass, fail, NODE, ROOT } from './helpers.mjs';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';

console.log('\n🧪 Testing --flag=value parity (doctor, upskill)...');

const sandbox = mkdtempSync(join(tmpdir(), 'co-flag-equals-'));

/** Spawn a script with a sandboxed data root. */
function run(script, args, dataRoot) {
  const res = spawnSync(NODE, [join(ROOT, script), ...args], {
    cwd: ROOT, encoding: 'utf-8', timeout: 60000, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, CAREER_OPS_ROOT: dataRoot, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: '', CAREER_OPS_CLI: 'claude' },
  });
  return { code: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

const parseJson = (text) => { try { return JSON.parse(text); } catch { return null; } };

try {
  // ── doctor.mjs --target ──────────────────────────────────────────────
  // The doctor starts with its data root on an EMPTY directory; the target
  // has resume.md. Only a target that is actually read drops resume.md from missing.
  {
    const startRoot = join(sandbox, 'doctor-start');
    const target = join(sandbox, 'doctor-target');
    mkdirSync(startRoot);
    mkdirSync(target);
    writeFileSync(join(target, 'resume.md'), '# Synthetic CV\n');

    const spaced = parseJson(run('doctor.mjs', ['--json', '--target', target], startRoot).stdout);
    const equals = parseJson(run('doctor.mjs', ['--json', `--target=${target}`], startRoot).stdout);
    if (spaced && !spaced.missing.includes('resume.md')) pass('doctor --target <dir> diagnoses <dir>');
    else fail(`doctor --target <dir> output: ${JSON.stringify(spaced)}`);
    if (equals && !equals.missing.includes('resume.md')) pass('doctor --target=<dir> diagnoses <dir>, not the starting root');
    else fail(`doctor --target=<dir> reported resume.md missing (read the wrong root): ${JSON.stringify(equals?.missing)}`);
  }

  // ── doctor.mjs --cli ─────────────────────────────────────────────────
  // An unknown name surfaces as a warning naming it; a dropped value never does.
  {
    const root = join(sandbox, 'doctor-cli');
    mkdirSync(root);
    const bogus = 'not-a-real-cli';
    const spaced = run('doctor.mjs', ['--json', '--cli', bogus], root);
    const equals = run('doctor.mjs', ['--json', `--cli=${bogus}`], root);
    if (spaced.stdout.includes(`Unknown --cli \\"${bogus}\\"`)) pass('doctor --cli <name> reads the name');
    else fail(`doctor --cli <name> did not report the name: ${spaced.stdout.slice(0, 200)}`);
    if (equals.stdout.includes(`Unknown --cli \\"${bogus}\\"`)) pass('doctor --cli=<name> reads the name');
    else fail(`doctor --cli=<name> dropped the name: ${equals.stdout.slice(0, 200)}`);
  }

  // ── upskill.mjs --min-reports ────────────────────────────────────────
  // An empty tracker always lands on "not enough data", which echoes the
  // threshold in effect.
  {
    const root = join(sandbox, 'upskill-root');
    mkdirSync(join(root, 'data'), { recursive: true });
    writeFileSync(join(root, 'data', 'applications.md'),
      '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|\n');

    const spaced = parseJson(run('upskill.mjs', ['--min-reports', '3'], root).stdout);
    const equals = parseJson(run('upskill.mjs', ['--min-reports=3'], root).stdout);
    if (spaced?.threshold === 3) pass('upskill --min-reports 3 uses threshold 3');
    else fail(`upskill --min-reports 3 output: ${JSON.stringify(spaced)}`);
    if (equals?.threshold === 3) pass('upskill --min-reports=3 uses threshold 3, not the default');
    else fail(`upskill --min-reports=3 used threshold ${equals?.threshold}`);

    // ── upskill.mjs --url-text ─────────────────────────────────────────
    // A missing file is the targeted branch's own Fatal: line; the aggregate
    // branch would instead print JSON at exit 0.
    const missing = join(sandbox, 'no-such-jd.txt');
    for (const [label, args] of [['--url-text <path>', ['--url-text', missing]], ['--url-text=<path>', [`--url-text=${missing}`]]]) {
      const res = run('upskill.mjs', args, root);
      if (res.code === 1 && res.stderr.includes('Fatal:') && res.stderr.includes(missing) && res.stdout.trim() === '') {
        pass(`upskill ${label} runs the targeted branch`);
      } else {
        fail(`upskill ${label}: code=${res.code} stdout=${JSON.stringify(res.stdout.slice(0, 160))} stderr=${JSON.stringify(res.stderr.slice(0, 160))}`);
      }
    }
  }
} finally {
  rmSync(sandbox, { recursive: true, force: true, maxRetries: 10 });
}
