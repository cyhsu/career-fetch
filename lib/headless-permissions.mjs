/**
 * lib/headless-permissions.mjs — the permission grant for unattended
 * (headless) Claude Code workers: batch evaluation and bulk CV tailoring.
 *
 * Why this exists. Both workers read job postings, which anyone can write, and
 * a batch worker may also WebFetch the posting itself. A posting can carry
 * text aimed at the agent. Under `--dangerously-skip-permissions` such text
 * would be steering an agent with an unrestricted shell. Here the worker gets
 * exactly what its mode file tells it to do, and nothing a prompt could talk
 * it into:
 *
 *   - Read/Glob/Grep, and Write/Edit, so it can read the CV and write its
 *     report, tracker row and CV HTML.
 *   - WebFetch/WebSearch only for the evaluation worker (it fetches the JD and
 *     researches pay and the company). The tailoring worker has no network.
 *   - Bash ONLY as `node <named repo script>`, listed below per worker. No
 *     general shell: `curl`, `rm`, `git`, `ssh`, `cat ~/.ssh/…` are all
 *     unapproved, and in `dontAsk` mode an unapproved call is refused instead
 *     of waiting for a person who is not there.
 *   - No writes to anything a granted script executes or loads (*.mjs,
 *     node_modules, package.json), nor to the rule files every later run reads
 *     (AGENTS.md, modes/, .claude/), nor to .env. Otherwise a posting could
 *     have the worker rewrite merge-tracker.mjs and then run it.
 *   - No reads of secrets: .env*, ~/.ssh, ~/.aws, ~/.gnupg.
 *   - No MCP servers (`--strict-mcp-config` with no config), so nothing from
 *     the user's own setup adds a tool outside these lists. That also keeps
 *     parallel workers from fighting over one shared browser (#506).
 *
 * Claude Code's prefix rules match the start of a command; `node x.mjs && rm
 * -rf ~` does not match `Bash(node x.mjs:*)` as a whole, so it is refused.
 *
 * tests/headless-permissions.test.mjs pins every list here and checks that each
 * named script exists, so a rename cannot silently drop a worker's tool.
 */

import { isMainModule } from './is-main-module.mjs';

/** Scripts the batch evaluation worker runs (batch/batch-prompt*.md). */
export const EVALUATE_SCRIPTS = [
  'evaluation-cache.mjs',
  'evidence-freshness.mjs',
  'generate-pdf.mjs',
  'merge-tracker.mjs',
  'salary-gap.mjs',
  'archive-posting.mjs',
  'keyword-match.mjs',
  'listing-fingerprint.mjs',
  'reserve-report-num.mjs',
  'check-jd-archive.mjs',
  'posting-guard.mjs',
];

/** Scripts the CV-tailoring worker runs (modes/prepare-resume.md and modes/prepare-resume/*.md). */
export const TAILOR_SCRIPTS = [
  'ats-payload.mjs',
  'build-cv-html.mjs',
  'check-output-names.mjs',
  'cv-sync-check.mjs',
  'cv-templates.mjs',
  'cv-title-check.mjs',
  'doctor.mjs',
  'find.mjs',
  'generate-cover-letter.mjs',
  'generate-pdf.mjs',
  'jd-skill-gap.mjs',
  'mark-pdf-ready.mjs',
  'merge-tracker.mjs',
  'set-status.mjs',
  'verify-ats.mjs',
  'verify-cv-facts.mjs',
  'verify-cv-structure.mjs',
];

/**
 * The fixed `node --input-type=module -e '…' {json-file}` launchers the batch
 * prompt documents (#5853) start with this exact prefix. Granting the prefix
 * lets those run; the inline program only spawns archive-posting.mjs or
 * keyword-match.mjs with validated arguments.
 */
const INLINE_LAUNCHER = 'node --input-type=module -e';

/** Never writable by a headless worker (Edit rules cover every write tool). */
export const DENY_WRITE = [
  '**/*.mjs', '**/*.js', '**/*.cjs', '**/*.sh',
  '**/package.json', '**/package-lock.json', '**/node_modules/**',
  '**/.env', '**/.env.*', '**/.career-ops-data',
  'AGENTS.md', 'CLAUDE.md', 'CODEX.md', 'GEMINI.md',
  'modes/**', '.agents/**', '.claude/**', '.github/**', 'batch/*.md',
];

/** Never readable by a headless worker. */
export const DENY_READ = [
  '**/.env', '**/.env.*', '~/.ssh/**', '~/.aws/**', '~/.gnupg/**', '~/.config/gh/**',
];

/** Arguments that would aim a granted script at another checkout or tracker. */
export const DENY_BASH = [
  'node doctor.mjs *--target*',
  'node check-jd-archive.mjs *--tracker*',
  'node check-jd-archive.mjs *--reports-dir*',
  'node check-jd-archive.mjs *--jds-dir*',
];

const WORKERS = {
  evaluate: { scripts: EVALUATE_SCRIPTS, network: true, inline: true },
  tailor: { scripts: TAILOR_SCRIPTS, network: false, inline: false },
};

/**
 * The permission flags for a headless `claude -p` worker.
 *
 * @param {'evaluate'|'tailor'} kind
 * @returns {string[]} argv tokens, placed before the prompt.
 */
export function headlessClaudeArgs(kind) {
  const worker = WORKERS[kind];
  if (!worker) throw new Error(`headlessClaudeArgs: unknown worker kind "${kind}"`);
  const allow = [
    'Read', 'Glob', 'Grep', 'Write', 'Edit',
    ...(worker.network ? ['WebFetch', 'WebSearch'] : []),
    ...worker.scripts.map((s) => `Bash(node ${s}:*)`),
    ...(worker.inline ? [`Bash(${INLINE_LAUNCHER}:*)`] : []),
  ];
  const deny = [
    ...(worker.network ? [] : ['WebFetch', 'WebSearch']),
    ...DENY_WRITE.map((p) => `Edit(${p})`),
    ...DENY_READ.map((p) => `Read(${p})`),
    ...DENY_BASH.map((c) => `Bash(${c})`),
  ];
  return [
    '--permission-mode', 'dontAsk',
    '--strict-mcp-config',
    '--allowedTools', allow.join(','),
    '--disallowedTools', deny.join(','),
  ];
}

if (isMainModule(import.meta.url)) {
  // `node lib/headless-permissions.mjs evaluate` prints one flag per line, for
  // batch/batch-runner.sh to read into a bash array without word-splitting.
  const kind = process.argv[2];
  if (kind === '--help' || kind === '-h') {
    console.log([
      'Usage: node lib/headless-permissions.mjs <kind>',
      '',
      'Prints the claude -p flags for one headless worker kind, one per line.',
      `Kinds: ${Object.keys(WORKERS).join(', ')}`,
      '',
      'Options:',
      '  --help, -h   Show this help',
    ].join('\n'));
    process.exit(0);
  }
  try {
    process.stdout.write(`${headlessClaudeArgs(kind).join('\n')}\n`);
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
}
