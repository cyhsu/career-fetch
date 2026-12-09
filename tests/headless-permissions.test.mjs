// tests/headless-permissions.test.mjs — pins the grant unattended workers get
// (lib/headless-permissions.mjs), so it can only change on purpose.
//
// A batch worker reads job postings, which anyone can write. These tests hold
// the line that makes that safe: no general shell, no blanket approval, no
// writes to anything a granted script runs, and no reads of secrets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './helpers.mjs';
import {
  EVALUATE_SCRIPTS, TAILOR_SCRIPTS, DENY_WRITE, DENY_READ, headlessClaudeArgs,
} from '../lib/headless-permissions.mjs';

const flag = (args, name) => args[args.indexOf(name) + 1] ?? '';
const list = (args, name) => flag(args, name).split(',');

for (const kind of ['evaluate', 'tailor']) {
  test(`${kind}: dontAsk mode, no MCP servers, never a blanket approval`, () => {
    const args = headlessClaudeArgs(kind);
    assert.equal(flag(args, '--permission-mode'), 'dontAsk');
    assert.ok(args.includes('--strict-mcp-config'));
    for (const bad of ['--dangerously-skip-permissions', 'bypassPermissions', 'acceptEdits']) {
      assert.ok(!args.join(' ').includes(bad), `${kind} args carry ${bad}`);
    }
  });

  test(`${kind}: Bash is granted only as node <named repo script>`, () => {
    const allowed = list(headlessClaudeArgs(kind), '--allowedTools');
    assert.ok(!allowed.includes('Bash'), 'a bare Bash grant is a general shell');
    const bash = allowed.filter((t) => t.startsWith('Bash('));
    assert.ok(bash.length > 0);
    for (const rule of bash) {
      assert.match(rule, /^Bash\(node (?:[\w.-]+\.mjs|--input-type=module -e):\*\)$/, rule);
    }
  });

  test(`${kind}: scripts, modules, rule files and secrets are protected`, () => {
    const denied = list(headlessClaudeArgs(kind), '--disallowedTools');
    for (const p of ['**/*.mjs', '**/node_modules/**', '**/package.json', 'AGENTS.md', 'modes/**', '.claude/**', '**/.env']) {
      assert.ok(denied.includes(`Edit(${p})`), `${kind} may write ${p}`);
    }
    for (const p of ['**/.env', '~/.ssh/**', '~/.aws/**']) {
      assert.ok(denied.includes(`Read(${p})`), `${kind} may read ${p}`);
    }
  });
}

test('only the evaluation worker reaches the network', () => {
  assert.ok(list(headlessClaudeArgs('evaluate'), '--allowedTools').includes('WebFetch'));
  const tailor = headlessClaudeArgs('tailor');
  assert.ok(!list(tailor, '--allowedTools').includes('WebFetch'));
  assert.ok(list(tailor, '--disallowedTools').includes('WebFetch'));
});

test('every granted script exists in the repo', () => {
  for (const s of new Set([...EVALUATE_SCRIPTS, ...TAILOR_SCRIPTS])) {
    assert.ok(existsSync(join(ROOT, s)), `granted script ${s} does not exist`);
  }
});

test('every script the batch prompt runs is granted to the evaluation worker', () => {
  const prompt = readFileSync(join(ROOT, 'batch', 'batch-prompt.md'), 'utf8')
    + readFileSync(join(ROOT, 'batch', 'batch-prompt-match.md'), 'utf8');
  const named = new Set([...prompt.matchAll(/`node ([\w.-]+\.mjs)/g)].map((m) => m[1]));
  const missing = [...named].filter((s) => !EVALUATE_SCRIPTS.includes(s));
  assert.deepEqual(missing, [], 'the batch prompt tells the worker to run a script it is not granted');
});

test('unknown worker kind is refused', () => {
  assert.throws(() => headlessClaudeArgs('pdf'));
  const r = spawnSync(process.execPath, [join(ROOT, 'lib', 'headless-permissions.mjs'), 'nope'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
});

test('batch-runner.sh and batch-tailor.mjs take their flags from this module', () => {
  const runner = readFileSync(join(ROOT, 'batch', 'batch-runner.sh'), 'utf8');
  assert.match(runner, /lib\/headless-permissions\.mjs" evaluate/);
  const tailor = readFileSync(join(ROOT, 'batch-tailor.mjs'), 'utf8');
  assert.match(tailor, /headlessClaudeArgs\('tailor'\)/);
});

test('the deny lists are non-empty constants', () => {
  assert.ok(DENY_WRITE.length > 5 && DENY_READ.length > 3);
});
