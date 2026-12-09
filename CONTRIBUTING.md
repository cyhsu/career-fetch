# Contributing to career-fetch

Thanks for your interest. career-fetch is a local-first job-search toolkit that runs inside your AI coding CLI (Claude Code, Codex, Antigravity or Grok). It began as a copy of [career-ops](https://github.com/career-ops-hq/career-ops) (MIT, see [NOTICE](NOTICE)) and is maintained on its own: changes are not synced from upstream, and upstream issues or PRs are not tracked here.

The project is maintained by one person ([MAINTAINERS.md](MAINTAINERS.md)), so reviews come in batches. A small PR with a clear description and green CI is the fastest one to merge.

## Before Submitting a PR

**For a new feature, a new mode or command, or an architecture change, please open an issue first.** It saves you from building something that has to be redirected, and lets us agree on direction before you write code.

**Going straight to a PR is welcome — no issue needed — for:** bug fixes, new zero-auth scanner providers, docs, and translations. The one exception is a change to an [owner-reviewed path](#owner-reviewed-paths): open an issue first there, even for a bug fix or a docs change. A typo fix there needs no issue.

A large feature PR that skipped the issue may be asked to start with one if it does not fit the architecture. That is a scope conversation, not a judgment on your work.

### What makes a good PR

- Fixes a bug listed in Issues, or a feature that was discussed and agreed in an issue
- Says what changed and why, and how you tested it
- Follows the existing code style and project philosophy (simple, minimal, quality over quantity)
- Keeps to one topic: two unrelated fixes are two PRs

### Owner-reviewed paths

[`.github/CODEOWNERS`](.github/CODEOWNERS) sends a change to any of these paths to the maintainer for review. A bad change here usually passes CI, so that review is the real check.

- Repo docs and governance: `README*.md`, `CONTRIBUTING.md`, `GOVERNANCE.md`, `MAINTAINERS.md`, `ARCHITECTURE.md`, `SECURITY.md`, `.github/CODEOWNERS`
- Agent rules (what every agent session is told to do): `CLAUDE.md`, `AGENTS.md`, `CODEX.md`, `GEMINI.md`, `.claude/settings.json`
- Reference files AGENTS.md hands off to: `modes/_files.md`, `modes/_headless.md`, `modes/_offer-verification.md`, `modes/_markets.md`, `modes/_onboarding.md`, `modes/_tracker-tsv.md`
- The skill router every CLI's entrypoint links to: `.agents/skills/career-fetch/SKILL.md`
- Unattended worker permissions (what a batch worker reading an untrusted posting may run, write and fetch): `lib/headless-permissions.mjs`, `batch/batch-runner.sh`, `batch-tailor.mjs`
- Scoring and the system/user data contract: `modes/_shared.md`, `DATA_CONTRACT.md`, `lib/user-layer.mjs`
- Plugin and template governance: `plugins-registry/`, `validate-plugin-registry.mjs`, `templates-registry/`, `validate-template-registry.mjs`, `lib/templates-registry.mjs`, `plugin-install.mjs`, `plugin-audit.mjs`, `plugins/_engine.mjs`, `plugins/_lock.mjs`, `plugins/_net.mjs`, `plugins/_registry.mjs`, `.github/workflows/`, `docs/PLUGIN_REVIEW.md`
- Dependencies (exact pins and the lockfile): `package.json`, `package-lock.json`
- Employer registry (CC BY 4.0 data) and its gate: `employers/`, `seeds/employers-validate.mjs`, `lib/ats-board-url.mjs`
- The experimental web UI: `web/`

What that means for you: open an issue before changing one of these (a typo fix excepted), keep the change small, and say in the PR what an agent or a user will do differently afterwards.

The area owners at the bottom of `CODEOWNERS` (`tests/`, `dashboard/`, `providers/`) are not on this list: those entries route review and need no issue first. `tests/contributing-owner-paths.test.mjs` fails when this list and `CODEOWNERS` disagree.

## Quick Start

1. For a new feature, mode, command or architecture change, open an issue first (see [Before Submitting a PR](#before-submitting-a-pr))
2. Fork the repo and create a branch (`git checkout -b fix/short-name`)
3. Install with the lockfile: `npm ci --ignore-scripts`
4. Make your change and run `node test-all.mjs --quick`
5. Commit, push, and open a Pull Request that references the issue if there is one

## What to Contribute

- **Scanner providers** for public, zero-auth job boards (see [`providers/ADDING_A_PROVIDER.md`](providers/ADDING_A_PROVIDER.md) and the [Source Indexing Policy](#source-indexing-policy))
- **Bug fixes** with a test that fails before the fix
- **Docs and translations** (see "Checking translated mode structure" below)
- **Modes and CLI support** after an issue agrees on the shape
- **Token savings**: a script that prints a summary instead of making the agent read a whole file, or a mode that loads less (see "Token Budget" in [AGENTS.md](AGENTS.md))

## Source Indexing Policy

career-fetch reads job listings from public sources: ATSes, job boards, company career pages, talent networks. It reads them on the job seeker's own machine, for that person. This policy is the bar every source meets, whoever proposes it. We don't judge a source's business model; we judge its data.

1. **What gets indexed.** Any source whose listings are real, attributed to an identifiable employer, and free for candidates to read and apply to. A source that paywalls listings or applications for candidates doesn't get indexed.

2. **Canonical URL.** Each listing carries the shortest verifiable path to the employer the source exposes (the ATS or direct application URL when available). The source's own page may travel as secondary attribution.

3. **Paid placement doesn't reach the candidate.** Promoted content cannot buy position in career-fetch. Ranking happens on each user's machine, against that user's CV, and career-fetch carries no sponsored placements of any kind. Providers traverse their source's complete inventory, so a source cannot shape what the user sees by what it returns first.

4. **Indexing is not endorsement, and distribution is not owed.** Being in the registry is not a recommendation, and no source is owed placement, traffic, or permanence. Sources are listed with their operator declared: the operator is whoever decides that the listings are there and benefits from it, not the software that hosts them (a company whose board runs on an ATS is the operator of that board; a job board is the operator of everything it lists).

5. **Aggregation stays local.** A provider reads its own source. Cross-source aggregation, ranking and matching run in career-fetch on your machine and are never delegated to a source or to a third-party service.

6. **Read what is public, and say who is reading.** A provider reads a posting so one person can understand it and, if it fits, apply on the employer's own page (rule 2). It builds no shared index and republishes nothing: what it reads is kept only in the user's own files. Every request says who it is, with a user agent that links to this repository. A reader that sweeps a whole site makes one request at a time to a host, at least a second apart, and keeps to a `Crawl-delay` or a `Retry-After` the host states. Three things are always a stop: content behind a login or a user account (LinkedIn and the like); anything that needs a CAPTCHA solved; and a source whose operator asks career-fetch not to read it, which is removed ([open an issue](https://github.com/cyhsu/career-fetch/issues/new) to ask).

The [Source Indexing Log](docs/SOURCE_INDEXING_LOG.md) records how sources were checked, including entries carried over from career-ops.

To propose a source: [open a source proposal](https://github.com/cyhsu/career-fetch/issues/new?template=source-proposal.yml) walking through these six rules, or open a PR with the provider. The same six rules apply before merge.

## Guidelines

- Keep modes language-agnostic when possible (the agent handles many languages)
- Scripts should handle missing files gracefully (check `existsSync` before `readFileSync`)
- Scripts the agent calls should print a short summary by default and the full data only behind a flag (`--json`, `--full`), so a session reads less
- Dashboard changes require a build (`npm run build:dashboard`): test with real data before submitting
- Changes to `dashboard/` or `templates/states.yml` need `go test ./...` run from `dashboard/`; `node test-all.mjs` does not run it
- Don't commit personal data (cv.md, profile.yml, applications.md, reports/). `lib/user-layer.mjs` lists every user file
- Add a dependency only after an issue, pin it to an exact version, and commit the updated `package-lock.json`
- An English doc change and its mechanical updates to the languages that already have that file go in the same PR

## What we do NOT accept

- **PRs that read behind a login or solve CAPTCHAs** (LinkedIn and other signed-in platforms). A provider reads what any visitor sees without signing in (Source Indexing Policy, rule 6).
- **PRs that auto-submit applications** without human review. career-fetch is a decision-support tool, not a spam bot.
- **PRs that add external API dependencies** without prior discussion in an issue.
- **PRs that widen the batch worker's permissions** to a general shell, `--dangerously-skip-permissions`, or blanket file writes. A batch worker reads untrusted postings; its grant stays the scoped list in `lib/headless-permissions.mjs`.
- **Self-update or telemetry code**: no update checks, no install counters, no prompts asking the user for a star or a testimonial.
- **Integrations that send your data to a third-party service**: providers or sync features that push your CV, pipeline or notes to an external account. Reading *public* job-listing APIs locally is welcome; routing personal data through someone else's service is not.
- **Feature PRs against bundled plugins** (`plugins/apify`, `plugins/gmail`, `plugins/notion`). Bundled plugins are reference seeds and take security and compatibility fixes only; publish your own plugin instead (see [docs/PLUGINS.md](docs/PLUGINS.md)).
- **PRs containing personal data** (real CVs, emails, phone numbers). Use `examples/` with fictional data instead.

### What belongs in core

Every merged feature is a promise to maintain it (docs, tests, agent context). Before proposing one, check:

1. **Is it on the core path?** Discover postings, evaluate, tailor, apply, track, close the loop. A feature that lives *next to* the path (contact management, calendaring, note-taking) starts as a plugin.
2. **Who pays the maintenance?** A feature that adds a new data file, script or mode for everyone needs demand from more than one person, or a plugin home.
3. **Does it match the project's shape?** Expect to be asked for the spelling that matches the codebase before the merge.

Failing one of these is a routing, not a rejection: open the issue and we will say which door fits (core, plugin, or separate project).

## Development

```bash
# Scripts
npm run doctor                # Setup validation
node verify-pipeline.mjs     # Health check
node cv-sync-check.mjs        # Config check

# Dashboard
npm run build:dashboard       # go build with platform-correct binary name
npm run serve:dashboard       # launch the TUI against the repo root
(cd dashboard && go test ./...)  # Go tests; CI runs them next to test-all

# Tests
node test-all.mjs             # Full suite — run before pushing/opening a PR
node test-all.mjs --quick     # Full suite, skipping the dashboard build
node test-all.mjs --only providers/themuse   # Run just one provider's test(s)
node test-all.mjs --quick --jobs 4           # Run at most 4 test files at a time
```

**The test files under `tests/` run in parallel**, one process each, as many at
a time as the machine has CPUs, and the inline sections of `test-all.mjs` run
alongside them in one of those slots. `--jobs N` changes that for one run and
`CAREER_OPS_TEST_JOBS=N` for a machine; `1` runs everything one after another
in a single process. The log comes out in the same order either way. If a test
passes alone and fails in a full run (or the reverse), rerun with `--jobs 1`
and see "Parallel runs" in [`tests/README.md`](tests/README.md) for what a
suite may not rely on.

**Any new test belongs in its own file** under `tests/`, not as a numbered
section inside `test-all.mjs`. Anything matching `tests/**/*.test.mjs` is
auto-discovered, so there is nothing to register and no section number to pick.
A new file also collides with nobody: several contributors adding sections to
`test-all.mjs` at the same time all edit its final lines, and each merge forces
a rebase on the rest.

**Adding a scanner provider?** See
[`providers/ADDING_A_PROVIDER.md`](providers/ADDING_A_PROVIDER.md) — the full
contract, the mandatory guards, and what `tests/providers/{name}.test.mjs`
must cover.

**Adding a test for the web app:** web suites live under `web/tests/`. A suite
that covers one module mirrors that module's path below `web/src/` and takes its
name (`src/lib/clean-chips.mjs` → `tests/lib/clean-chips.test.mjs`); a suite that
pins a behaviour across modules is named for the behaviour instead, which is what
roughly half of `web/tests/` does. `web/`'s own `npm test` glob-discovers them
either way, so no registration is needed there either — but keep them out of
`web/src/` (Next.js scans that tree) and write them as `.mjs`, since there is no
TypeScript loader for `node --test`. `web/README.md` has the detail;
`tests/web-test-layout.test.mjs` enforces the *discovery* half on every PR — that
the glob reaches every suite on disk and that `web/`'s engines floor can run it.
The naming is a convention, not a checked contract.

**`--only` is a dev convenience, not a PR gate:** it runs *only* the discovered
`tests/` files matching the given substring and skips every inline core
section (syntax, scripts, dashboard, data contract, personal data, paths,
etc.). A green `--only` run is **not** a green suite — always run the full
`node test-all.mjs` before pushing.

**A test that needs a real Chromium or a TeX engine** skips (or warns) where
the tool is missing, and the `test` CI job installs neither. Declare the tool so
that CI still runs it: call `toolRequired('browser')` in a node:test `skip`
condition (from `tests/required-tools.mjs`), or `toolUnavailable('browser', …)`
in place of `warn()` (from `tests/helpers.mjs`); `'latex'` for a TeX engine. The
`tool-suites` CI job runs `node test-all.mjs --needs browser,latex` in the
cv-visual Docker image, where a missing tool fails the run instead of skipping
it.
`tests/required-tools-declared.test.mjs` fails a suite that launches Chromium
without declaring it.

### Checking translated mode structure

Run `node i18n-drift.mjs --lang tr` (repeat `--lang` for several languages),
or omit `--lang` to check every locale. `--json` emits machine-readable results;
`--summary` prints language totals. The checker runs offline with Node alone and
reports drift without failing; `--fail-under N` is the opt-in exception, exiting
1 when any selected locale's coverage is below N%, for a CI gate you configure.
It checks existing mode files, including nested interview modes, and files
promised in each locale's README. Languages shipping only the core subset are
not penalized for modes they have not translated.

Coverage compares Markdown heading levels and order, not translated words or
prose. Fenced examples and comments are excluded. Missing structural slots are
listed with canonical names and line numbers; when several alignments are
possible, the report lists candidate locations instead of claiming which title
is absent. **100% is structural coverage, not proof of translation completeness**:
an unrelated section with the same shape can hide an omission. Translation
review and the separate evaluation-template parity checks still apply.


## Need Help?

- Questions and ideas: [GitHub Discussions](https://github.com/cyhsu/career-fetch/discussions), or an issue if Discussions is off
- Bugs: [open a bug report](https://github.com/cyhsu/career-fetch/issues/new?template=bug_report.yml)
- Security problems: report them privately, never in a public issue (see [SECURITY.md](SECURITY.md))
- How decisions are made: [GOVERNANCE.md](GOVERNANCE.md). Expected behavior: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
