// tests/batch-runner-worker-dispatch.test.mjs — how batch/batch-runner.sh
// launches a worker.
//
// Batch runs only `claude -p`, with the scoped grant from
// lib/headless-permissions.mjs (see tests/headless-permissions.test.mjs). This
// suite pins the launch itself: the exact argv the worker gets, that it never
// reads the runner's stdin, that --worker-timeout stops it, that a too-large
// timeout is refused before Bash arithmetic can wrap it, and that any other
// --cli is refused instead of falling back to a blanket-approval launch.
//
// It extracts the real claude_args build, dispatch case and run_worker() from
// the script and runs them with a stub `claude` on PATH, so it cannot drift.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, rmSync, stageHeadlessPermissions } from './helpers.mjs';
import { headlessClaudeArgs } from '../lib/headless-permissions.mjs';

const SRC = readFileSync(join(ROOT, 'batch/batch-runner.sh'), 'utf8').replace(/\r\n/g, '\n');
const build = SRC.match(/  local -a claude_args=\(-p\)\n[\s\S]*?\n  claude_args\+=\(--append-system-prompt-file "\$resolved_prompt" "\$prompt"\)\n/)?.[0];
const dispatch = SRC.match(/    case "\$CLI" in\n      claude\)\n[\s\S]*?\n    esac\n/)?.[0];
const runWorker = SRC.match(/^run_worker\(\) \{\n[\s\S]*?\n\}\n/m)?.[0];

test('the runner still has the blocks this suite extracts', () => {
  assert.ok(build, 'claude_args build block not found');
  assert.ok(dispatch, 'dispatch case not found');
  assert.ok(runWorker, 'run_worker() not found');
  assert.doesNotMatch(SRC, /--dangerously-skip-permissions|--always-approve|--yolo/);
});

function stub(bin, body) {
  const path = join(bin, 'claude');
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
  if (process.platform === 'win32') {
    try { execFileSync(getBash(), ['-c', 'chmod +x bin/claude'], { cwd: join(bin, '..') }); } catch {}
  } else {
    chmodSync(path, 0o755);
  }
}

function launch(work, { model = '', timeout = 600 } = {}) {
  const systemPrompt = join(work, 'system-prompt.md');
  writeFileSync(systemPrompt, 'SYSTEM PROMPT');
  const logFile = join(work, 'worker.log');
  const script = join(work, 'launch.sh');
  writeFileSync(script, [
    'set -euo pipefail',
    'CLI=claude',
    `PROJECT_DIR=${JSON.stringify(work)}`,
    `RESOLVED_MODEL=${JSON.stringify(model)}`,
    `WORKER_TIMEOUT=${timeout}`,
    'prompt="JOB PROMPT"',
    `resolved_prompt=${JSON.stringify(systemPrompt)}`,
    `log_file=${JSON.stringify(logFile)}`,
    runWorker,
    'wrapper() {',
    build,
    '  local exit_code=0',
    dispatch,
    '  printf \'EXIT:%s\\n\' "$exit_code"',
    '}',
    'wrapper',
  ].join('\n'));
  const env = { ...process.env, PATH: `${join(work, 'bin')}${delimiter}${process.env.PATH}` };
  const started = Date.now();
  const out = execFileSync(getBash(), [script], { encoding: 'utf8', timeout: 60_000, env, input: 'RUNNER STDIN\n' });
  const log = existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';
  return { out, log, seconds: (Date.now() - started) / 1000, args: log.split('\n').filter((l) => l.startsWith('ARG:')).map((l) => l.slice(4)) };
}

function withWork(fn) {
  const work = mkdtempSync(join(tmpdir(), 'batch-dispatch-'));
  try {
    mkdirSync(join(work, 'bin'));
    stageHeadlessPermissions(work);
    fn(work);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

test('claude gets -p, the scoped grant, the system prompt file and the job, in that order', () => withWork((work) => {
  stub(join(work, 'bin'), 'printf \'ARG:%s\\n\' "$@"\nif IFS= read -r line; then echo "STDIN:$line"; else echo "STDIN:eof"; fi');
  const { out, log, args } = launch(work);
  assert.match(out, /EXIT:0/);
  const expected = ['-p', ...headlessClaudeArgs('evaluate'), '--append-system-prompt-file', join(work, 'system-prompt.md'), 'JOB PROMPT'];
  assert.deepEqual(args, expected);
  assert.match(log, /STDIN:eof/, 'the worker read the runner\'s stdin');
}));

test('a resolved model is passed as --model before the prompt file', () => withWork((work) => {
  stub(join(work, 'bin'), 'printf \'ARG:%s\\n\' "$@"');
  const { args } = launch(work, { model: 'claude-sonnet-5-5' });
  const at = args.indexOf('--model');
  assert.ok(at > 0 && args[at + 1] === 'claude-sonnet-5-5');
  assert.ok(at < args.indexOf('--append-system-prompt-file'));
}));

test('a worker past --worker-timeout is stopped with exit 124 and the log says so', () => withWork((work) => {
  stub(join(work, 'bin'), 'sleep 30');
  const { out, log, seconds } = launch(work, { timeout: 2 });
  assert.match(out, /EXIT:124/);
  assert.ok(seconds < 20, `took ${seconds}s`);
  assert.match(log, /worker timed out after 2s/);
}));

function runnerFixture() {
  const work = mkdtempSync(join(tmpdir(), 'batch-dispatch-flags-'));
  const batch = join(work, 'batch');
  mkdirSync(batch);
  copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
  stageHeadlessPermissions(work);
  writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
  writeFileSync(join(batch, 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttps://jobs.fabrikam.example/1\ttest\t\n');
  const bin = join(work, 'bin');
  mkdirSync(bin);
  // The prerequisite check wants a CLI on PATH; a dry run never calls it.
  for (const name of ['claude', 'grok', 'codex', 'opencode']) writeFileSync(join(bin, name), '#!/usr/bin/env bash\nexit 99\n', { mode: 0o755 });
  const env = { ...process.env, PATH: bin + delimiter + process.env.PATH };
  const run = (...args) => spawnSync(getBash(), [join(batch, 'batch-runner.sh'), '--dry-run', '--model', 'test-model', ...args], { encoding: 'utf8', timeout: 10000, env });
  return { work, run };
}

test('--worker-timeout refuses values Bash arithmetic would wrap and accepts the 64-bit range', () => {
  const { work, run } = runnerFixture();
  try {
    for (const v of ['9223372036854775808', '18446744073709551616', '0009223372036854775808', '99999999999999999999']) {
      const r = run('--worker-timeout', v);
      assert.equal(r.status, 1, v);
      assert.match(r.stdout, /--worker-timeout must be at most 9223372036854775807/, v);
    }
    for (const v of ['0', '0009', '9223372036854775807']) assert.equal(run('--worker-timeout', v).status, 0, v);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('any --cli other than claude is refused, even when that CLI is installed', () => {
  const { work, run } = runnerFixture();
  try {
    for (const cli of ['grok', 'codex', 'opencode', 'gemini']) {
      const r = run('--cli', cli);
      assert.equal(r.status, 1, cli);
      assert.match(r.stdout + r.stderr, /Unknown --cli '.+'\. Batch supports only claude/, cli);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
