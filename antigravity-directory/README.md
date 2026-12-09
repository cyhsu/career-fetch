# career-fetch

Open-source AI job search that runs locally: scan job portals, evaluate listings into a structured A-H report with a 1-5 score, tailor your CV and track your applications. Your CV, reports and tracker are files on your machine.

This is the career-fetch plugin for the Antigravity Marketplace. Project home: https://github.com/cyhsu/career-fetch

## How it works

The plugin adds one skill, `career-fetch`. The skill is a router: the modes, scripts and rules it follows live in a career-fetch folder on your machine.

On first use the skill looks for an existing career-fetch folder: the one named in `CAREER_OPS_ROOT`, then `./career-fetch`, then `~/career-fetch`. If there is none, the skill points you to the career-fetch install instructions at https://github.com/cyhsu/career-fetch#install. Once career-fetch is installed, open its folder in Antigravity, then paste a job URL or ask for a mode, for example a portal scan or a tailored CV.

career-fetch runs in the Antigravity agent, in the Antigravity App and in the Antigravity CLI: the agent runs its scripts on your machine.

## What it runs, sends and fetches

**The plugin itself** is one Markdown file. It has no hooks, no MCP servers, no rules, no subagents and no scripts, and it neither runs nor installs anything.

**The install** is a separate step you run yourself, following https://github.com/cyhsu/career-fetch#install:

- `git clone` downloads career-fetch from GitHub (github.com/cyhsu/career-fetch) into its own folder.
- `npm ci --ignore-scripts` installs the exact versions of the Node packages pinned in `package-lock.json` from the npm registry, with no install hooks, and Playwright downloads a Chromium browser when you ask it to.

**Day to day**, career-fetch runs Node scripts from that folder:

- **Your files stay local.** Your CV, profile, reports and tracker are files in the folder. No account, no telemetry, no backend of ours.
- **The AI model sees what you work on.** The job descriptions and the parts of your CV it evaluates go to the model you use in Antigravity, as part of the conversation. A few optional scripts call another AI provider (Google Gemini, OpenAI, OpenRouter or a local Ollama) only if you set up that provider's key yourself.
- **Portal scans read public job listings.** They fetch listings from the job boards you turn on in `portals.yml`: applicant tracking systems such as Greenhouse, Ashby, Lever, Workable and SmartRecruiters, and the regional boards in [`providers/`](https://github.com/cyhsu/career-fetch/tree/main/providers). These requests read listings; they don't send your CV or profile.
- **A browser on your machine.** Playwright opens job pages in a headless Chromium to read listings and to check whether a role is still open, and it renders your CV to PDF locally.
- **No update checks.** career-fetch never checks for or downloads a newer version by itself. You update it with `git pull` when you choose to.
- **Optional local apps.** A web UI (`npm run ui`) listens only on 127.0.0.1; it refuses to open to the network unless you allow that explicitly. A terminal dashboard you build yourself with Go (`npm run build:dashboard`) compiles on your machine and downloads its Go modules through the Go module proxy.
- **Optional scheduled scans.** Only if you install them: `web/scripts/install-scan-schedule.sh` adds a user-level LaunchAgent (macOS) or one marked crontab line (Linux), and `install-scan-schedule.ps1` adds a scheduled task (Windows). Every 15 minutes it runs at most one of the scans you saved in the web UI. `uninstall-scan-schedule.sh` (or `.ps1`) removes it.

career-fetch can fill application forms and draft answers. It drafts and fills; it never submits. You press Submit.

## Privacy and license

- What leaves your machine, and where it goes: [What it runs, sends and fetches](#what-it-runs-sends-and-fetches), above.
- career-fetch has no website, account or mailing list, so there is no other data to cover.
- License: MIT. See [LICENSE](LICENSE). career-fetch started from career-ops (MIT); see NOTICE in the repository.
