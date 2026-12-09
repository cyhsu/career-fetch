# Supported CLIs

career-fetch supports four AI coding CLIs. The rules every CLI follows live in `AGENTS.md`; each CLI finds the same skill router through its own entrypoint, and each entrypoint is a symlink to `.agents/skills/career-fetch/SKILL.md`.

| CLI | Rules load from | How to invoke | Plugin install | Batch |
| --- | --- | --- | --- | --- |
| Claude Code | `CLAUDE.md` → `AGENTS.md` | Interactive: `claude` (then `/career-fetch`). Headless: `claude -p "prompt"` | `/plugin marketplace add cyhsu/career-fetch` then `/plugin install career-fetch@career-fetch` ([CLAUDE_PLUGIN.md](CLAUDE_PLUGIN.md)) | Yes |
| Codex | `CODEX.md` → `AGENTS.md` ([CODEX.md](CODEX.md)) | Interactive: `codex` (then ask in plain text). Headless, read-only: `codex exec --sandbox read-only "prompt"` | `.codex-plugin/` | No |
| Antigravity CLI | `AGENTS.md` (`GEMINI.md` redirects there) | Interactive: `agy` (then `/career-fetch`). Headless, read-only: `agy -p "prompt"` | `antigravity-directory/` ([README](../antigravity-directory/README.md)) | No |
| Grok Build CLI | `AGENTS.md` | Interactive: `grok` (then `/career-fetch`). Headless, read-only: `grok -p "prompt"` | none; use the checkout | No |

Every mode works interactively in all four. If a slash command is unavailable (common in Codex), ask for the mode by name: `Run the career-fetch scan mode.`

## Why batch runs on Claude Code only

`batch/batch-runner.sh` starts one headless worker per job posting, and each worker reads an untrusted page. The rule in `AGENTS.md` → "Security Rules" is that a headless worker never gets a blanket auto-approve flag: it may run the named career-fetch scripts and nothing else. Claude Code can express exactly that (`--permission-mode dontAsk` plus an allow-list of `Bash(node <script>.mjs:*)` rules and deny rules for everything else, built by `lib/headless-permissions.mjs`). The other three cannot do it without approving every shell command:

- **Antigravity (`agy -p`)** denies shell commands unless a rule allows them, and its command rules read only the first command on a line: tested on Windows, `node -v; Get-Date -Format yyyy` ran both parts under a `node .*` rule. A denied action also exits 0, so a runner could not tell a refusal from a success.
- **Codex (`codex exec`)** offers sandbox levels, not a per-command allow-list: a worker that can run `node` can run any `node -e` code.
- **Grok (`grok -p`)** has tool deny lists but no allow-list for specific commands.

So the runner refuses any `--cli` other than `claude` with "Unknown --cli '…'. Batch supports only claude". If one of these CLIs gains a permission check that covers the whole command line, its grant can be added to `lib/headless-permissions.mjs` and the runner, with a test in `tests/headless-permissions.test.mjs`.

Without batch you lose only the parallel, unattended run. Evaluating a posting interactively (paste a URL; the agent reads the page with its own web tool) works the same in every CLI.

## Ranking a pipeline without tools

`rank-pipeline.mjs` scores pipeline rows from their company, title and URL text only, with every tool turned off. That needs no grant, so it can call any installed CLI; it detects one automatically, or takes `--cli <name>`.

## Grok Build CLI

Grok reads `AGENTS.md` and finds the skill at `.grok/skills/career-fetch/SKILL.md`. There is no plugin package for Grok: clone the repository and run `grok` in it.

## The web UI

The experimental web UI (`web/`) can still drive other CLIs it inherited from career-ops (Gemini, Kimi, OpenCode, Pi, Copilot, Qwen, Hermes, Oh My Pi; the list is `KNOWN` in `web/src/lib/clis.ts`), each behind the per-CLI fence in `web/src/lib/cli-fencing.mjs`. They are not supported: nothing outside `web/` is tested against them, and they may be removed.
