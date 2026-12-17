# Setup Guide

## Prerequisites

- An AI coding CLI: [Claude Code](https://claude.ai/code), Codex, Antigravity CLI or Grok Build CLI (see [Supported CLIs](SUPPORTED_CLIS.md))
- [Node.js](https://nodejs.org) 22.13+ and `git`. 22.13 is the first release where `node:sqlite`, used by the tracker index (see [tracker](SCRIPTS.md#tracker)), needs no flag
- (Optional) A LaTeX engine, only for the `latex` / `latex-tex` CV modes: `brew install tectonic` on macOS, or `node install-latex-engine.mjs` on any OS. Tectonic fetches only the TeX packages a CV uses and is the only engine that builds the Chinese/Japanese/Korean template

## Quick Start

### Browser-only — Claude Code on the web

[Claude Code on the web](https://code.claude.com/docs/en/web-quickstart) can run
career-fetch without a local checkout. It is currently a research preview for
eligible Claude plans. A web session clones a GitHub repository into an
isolated cloud VM; it does not have your machine's files or local configuration.

1. Put career-fetch in a **private GitHub repository** that your account can
   access. You can use [GitHub Importer](https://docs.github.com/en/migrations/importing-source-code/using-github-importer/importing-a-repository-with-github-importer)
   with `https://github.com/cyhsu/career-fetch.git` as the source. A normal
   fork of this public repository is public, so do not use one for personal
   career data.
2. Open [claude.ai/code](https://claude.ai/code), connect GitHub, and select the
   private repository and branch. The Default cloud environment is enough for
   the first run; Anthropic's quick start explains plan-specific onboarding.
3. Submit this first task:

   ```text
   Set up career-fetch in this checkout. Run npm install, then start the first-run
   onboarding. Keep resume.md, data/, and reports/ out of Git.
   ```

career-fetch still uses ordinary workspace files in the cloud checkout, not
browser storage:

| Path (from the repository root) | What it holds |
|---|---|
| `resume.md` | Your master CV |
| `data/` | Tracker and other private workflow state |
| `reports/` | Job evaluations and generated reports |

`resume.md`, runtime content under `data/`, and Markdown files directly under
`reports/` are intentionally git-ignored because they contain personal data.
That also means a normal web-session branch push does **not** persist them to
GitHub: a new cloud session starts from the repository again, without the
ignored files from the previous VM. Keep a personal workflow in one session
and move any output you need to secure storage before its environment expires
([backup patterns](BACKUP_STRATEGIES.md)). Never force-add these paths. For a durable workspace shared across many
sessions, use the local quick start below.

### Install

```bash
git clone https://github.com/cyhsu/career-fetch.git career-fetch
cd career-fetch
npm ci --ignore-scripts
```

`npm ci` installs the exact versions in `package-lock.json`, and `--ignore-scripts` keeps any package's install script from running. career-fetch never updates itself: to take a newer version, run `git pull` and `npm ci --ignore-scripts` again. Then open your AI CLI in the folder:

```bash
claude   # or codex / agy / grok
```

Claude Code users can install the plugin instead (`/plugin marketplace add cyhsu/career-fetch`, see [CLAUDE_PLUGIN.md](CLAUDE_PLUGIN.md)).

**On first launch, career-fetch walks you through setup by chatting** — it asks for your CV, your details (name, target roles, salary), and sets up the job scanner with pre-configured companies. Nothing to edit by hand: just answer its questions. Then paste a job offer URL or description and it evaluates it, writes a report, generates a tailored PDF, and tracks it.

If you are using Codex, start the interactive session with `codex`. Slash commands are not guaranteed in Codex, so use the same mode names in a prompt if `/career-fetch` is unavailable:

```text
Evaluate this JD with career-fetch auto-pipeline: https://company.com/jobs/123
Run the career-fetch scan mode.
Run the career-fetch pipeline mode.
Run the career-fetch pdf mode.
Run the career-fetch email mode for the latest evaluated role. Draft only; never sends, submits, or clicks.
Run the career-fetch tracker mode.
```

For one-shot workers or batch tasks in Codex, use `codex exec`. See [docs/CODEX.md](CODEX.md) for the full guide.

```bash
codex exec "Evaluate this JD with career-fetch auto-pipeline: https://company.com/jobs/123"
codex exec "Run career-fetch scan mode in this repo."
codex exec "Run career-fetch pipeline mode for data/pipeline.md."
codex exec "Run career-fetch pdf mode for the latest evaluated role."
codex exec "Run career-fetch email mode for the latest evaluated role. Draft only; do not send, submit, or click anything."
codex exec "Run career-fetch tracker mode and summarize the current statuses."
```

### Contributing for the first time

If you want to contribute to career-fetch, start with a small, focused change. Bug fixes, documentation, translations, and new zero-auth scanner providers can go straight to a pull request; new features, modes, commands, or architecture changes should start with an issue first.

The basic workflow is:

1. Fork the repository and create a branch from `main`.
2. Make one focused change and keep personal data such as `resume.md`, `profile.yml`, applications, and reports out of the commit.
3. Run the relevant checks; for a broad validation, use `node test-all.mjs --quick`.
4. Commit and push your branch to your fork.
5. Open a pull request against `cyhsu/career-fetch` and explain what changed and why.

See [CONTRIBUTING.md](../CONTRIBUTING.md) for the full contribution guidelines and examples of good first contributions.

### PDF rendering (one-time)

PDFs are rendered with a headless Chromium. Install it once per machine:

```bash
npx --no-install playwright install chromium
```

On NixOS, skip this step: the browsers it downloads can't run there. Use the flake dev shell instead, as described in [NIXOS.md](NIXOS.md).

On macOS releases where Playwright fails to install or launch bundled Chromium (e.g. macOS 12 Monterey), point Playwright to your system Google Chrome installation:

```bash
export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
```

The same setting applies to every command that launches a browser (scan, liveness checks, `doctor` and the PDF step), and it can go in your shell or in the `.env` of your data root. To let career-fetch find an installed browser instead of naming one, set `CAREER_OPS_BROWSER_AUTODETECT=true`: it uses the first browser it finds at its standard install location, in this order: Brave, Chrome, Edge, Chromium on macOS; Brave, Chrome, Chromium, Edge on Linux; Brave, Chrome, Edge on Windows (it does not look for Chromium there, so name it with `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`). Auto-detect is off by default, so a machine where the bundled Chromium works keeps using it, and `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` wins when both are set.

On a machine with several displays, set `CAREER_OPS_BROWSER_WINDOW_POSITION` to an `x,y` point on a display you are not using (in your shell or the data-root `.env`), so the windows that apply and liveness checks open land there instead of on your main screen. Coordinates are in points from the top-left corner of the main display, so a display to its left has a negative `x`: `CAREER_OPS_BROWSER_WINDOW_POSITION=-3840,-143`, for example. macOS moves a window placed where no display exists back onto the main display.

Pages career-fetch does not control (job boards, ATS pages, application forms) open in your installed Google Chrome when no browser is configured, because Google patches it faster than Playwright ships Chromium builds, and always with Chromium's sandbox on where it can start. On Linux the sandbox needs either the setuid `chrome-sandbox` helper that Google's Chrome package installs, or unprivileged user namespaces, and it never runs as root; where neither is available, career-fetch launches without it and `doctor` warns. If a launch fails with "No usable sandbox", set `CAREER_OPS_BROWSER_SANDBOX=off` in your shell or the data-root `.env` to launch without it, as Playwright does by default; `doctor` warns while it is set.

### Scanning through an outbound proxy

Node's ordinary `fetch()` may ignore `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` in a proxy-only sandbox. Provider requests can use those variables with `CAREER_OPS_TRUST_PROXY_EGRESS=1 node scan.mjs`. This uses a request-scoped proxy dispatcher; unrelated requests are unaffected, and `NO_PROXY` destinations still use the local private-address guard.

Set this flag **only when the configured proxy itself blocks connections to private, loopback and metadata addresses**. When a proxy resolves the destination remotely, career-fetch cannot verify that final address locally; the proxy must enforce that part of the SSRF boundary. Without this explicit trust setting, provider requests keep their normal direct transport and a DNS failure names the proxy setup needed. Proxy URLs containing credentials must use HTTPS, except a loopback proxy (`localhost`, `127.*` or `::1`), where the credentials never leave the machine; credential-free HTTP proxies remain supported. Existing installations keep direct transport after a system update; proxy environment variables alone do not enable it. Before enabling the flag, run `npm install` in the career-fetch directory to install the added `undici` dependency. It is loaded only for an opted-in request with a configured proxy, so direct scanning continues to work even before that dependency is installed.

The browser that the scanners, liveness checks and the dashboard's apply session start is different: all of its traffic goes through a local egress filter that refuses private, loopback and cloud-metadata addresses on every connection, redirects and DNS answers included. When `HTTPS_PROXY`, `HTTP_PROXY` or `ALL_PROXY` is set, the filter opens the browser's connections through that proxy, with or without `CAREER_OPS_TRUST_PROXY_EGRESS`, as Chromium does with those variables on Linux. A literal private address is still refused. A name is still checked when it resolves locally; a name that only the proxy can resolve is left to it. `NO_PROXY` destinations connect directly and are fully checked. The filter only chains through `http://` and `https://` proxies, not SOCKS, and the same credentials rule applies.

## Available Commands

| Action | How |
|--------|-----|
| Evaluate an offer | Paste a URL or JD text |
| Search for offers | `/career-fetch scan` or ask the agent to run `scan` |
| Process pending URLs | `/career-fetch pipeline` or ask the agent to run `pipeline` |
| Generate a PDF | `/career-fetch pdf` or ask the agent to run `pdf` |
| Draft application email | `/career-fetch email` or ask the agent to run `email`; draft-only, never sends, submits, or clicks |
| Batch evaluate | `/career-fetch batch` or use `codex exec "Run career-fetch batch mode ..."` |
| Check tracker status | `/career-fetch tracker` or ask the agent to run `tracker` |
| Fill application form | `/career-fetch apply` or ask the agent to run `apply` |

## Verify Setup

```bash
node cv-sync-check.mjs      # Check configuration
node verify-pipeline.mjs     # Check pipeline integrity
```

## Web UI (Optional)

```bash
npm --prefix web ci --ignore-scripts   # once
npm run ui                             # opens http://127.0.0.1:3000
```
