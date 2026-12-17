<h1 align="center">career-fetch</h1>

<p align="center">Local-first AI job search for your AI coding CLI.</p>

<p align="center">
  <a href="README.md">English</a> |
  <a href="README.zh-TW.md">繁體中文</a>
</p>

<p align="center">
Paste a job. On your machine, it tells you if it's still&nbsp;open and if it&nbsp;fits.<br>
It tailors your CV and drafts your&nbsp;answers. <strong>You&nbsp;press&nbsp;Submit</strong>, unless you start <code>auto-apply</code> by&nbsp;name.
</p>

<p align="center">
  <a href="https://github.com/cyhsu/career-fetch/actions/workflows/test.yml"><img src="https://github.com/cyhsu/career-fetch/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
  <img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="MIT">
  <img src="https://img.shields.io/badge/Node.js-22.13%2B-339933?logo=node.js&logoColor=white" alt="Node.js 22.13+">
</p>

> career-fetch began as a copy of [career-ops](https://github.com/career-ops-hq/career-ops) v1.41.0 (MIT) and is maintained here on its own. It does not sync with upstream, does not update itself, and sends no telemetry. See [NOTICE](NOTICE) for credits.

## Your turn

Paste one job you were about to apply to tonight. If it comes back <em>do not apply</em>, you just got the night back. If it comes back with a plan, you know what to do next.

```bash
git clone https://github.com/cyhsu/career-fetch.git career-fetch
cd career-fetch && npm ci --ignore-scripts
claude   # or codex / agy / grok
```

## What career-fetch does for you

Paste a job. It tells you whether that night is worth it.

- **Still open?** It checks that the posting is still live before you write a word.
- **Not you?** It scores the role against your real CV and tells you to skip a weak fit. You can override it.
- **Worth it?** It drafts the CV, the cover letter and the answers. You read them. You send them.
- **Who do I talk to?** It finds the person and drafts the note. It never sends it.
- **Where does it all go?** Every application stays on your machine. Nothing is uploaded to us.
- **What should I learn?** After a run of noes, it names the gap.

The first runs are rough. It does not know you yet. Talk to it: your CV, what you want, what you refuse. Think of it as a recruiter's first week.

On first launch it asks for all that in chat. Nothing to configure by hand.

## What career-fetch will not do

- **Submit an application you did not ask it to submit.** Every mode drafts the answer to every field and you review and click Submit. The one exception is [`auto-apply`](modes/auto-apply.md), which you start by name for the postings you name; it submits only past a score floor and a daily cap you set, saves a screenshot before and after, and stops at any CAPTCHA, login or question your files do not answer. The script never POSTs (`prepare-application.mjs`).
- **Send an email.** Drafts only. There is no mail transport anywhere in this codebase.
- **Phone home.** No telemetry, no update checks, no backend of ours. Your CV goes from your machine to the AI provider you chose, and nowhere else.
- **Push you to apply below 4.0/5.** It will tell you not to. You can override it, and it will say so.

It reformulates your CV; it must never fabricate it. A check in code stops a PDF whose numbers or facts appear in neither your CV nor your article digest, but it cannot judge every rewording yet. Read every CV before you send it. Details in the [FAQ](#faq).

## Features

| Feature                  | Description                                                                                                                              |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **A-H Evaluation**       | Role summary, CV match (with how much each requirement matters for this posting, and whether that weight came from the JD's own wording, its structure, or an estimate, labelled per requirement; an estimate can never be top-band), level strategy, comp research, personalization, interview prep (STAR+R) -- plus a Block G posting-legitimacy check (is it still open, is it a repost: observations, not verdicts), and a Work-Auth signal that flags an explicit no-sponsorship JD as a hard blocker |
| **Human-in-the-Loop**    | AI evaluates and recommends, you decide and act. Every mode stops before Submit and leaves the final call to you; the one exception is `auto-apply`, which submits only when you start it by name <!-- hitl: absolute guarantee. Keep "every mode stops before Submit" and the single named auto-apply exception; do not add "automatically", "by itself", "without your permission" or any other hedge when translating this row. -->               |
| **ATS PDF Generation**   | ATS-readable CVs tailored to each JD from your own experience, in Space Grotesk + DM Sans design                                                                                 |
| **Cover Letter Generator** | Research-backed cover letters with keyword mirroring, four interactive angle prompts (why/problems/approach/tone), draft-in-chat approval gate, and A4 PDF via the same HTML + Playwright pipeline as CVs. Auto-drafts on every evaluation; complete and generate on demand via `/career-fetch cover` |
| **Beyond the CV**        | Company research ([`deep`](modes/deep.md)) surfaces AI strategy, recent moves, engineering culture, and the angle your profile should take. Contact discovery ([`contacto`](modes/contacto.md)) identifies the hiring manager, recruiter, or team peer worth reaching out to and drafts a ≤300-character LinkedIn message tuned to each contact type. Formal application email drafts ([`email`](modes/email.md)) turn an evaluated report or pasted JD into a subject line, body, and attachment checklist without sending, submitting, or clicking anything. Applications get you in the queue; research gets you a conversation. |
| **Pattern Analysis**     | Rejection patterns and per-ATS-channel advance rates (`analyze-patterns.mjs`), lifetime funnel stats (`stats.mjs`), repost detection, a possible sign of a ghost job (`detect-reposts.mjs`) |

<details>
<summary><b>Everything else it does</b></summary>

| Feature                  | Description                                                                                                                              |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Auto-Pipeline**        | Paste a URL, get a full evaluation + PDF + tracker entry                                                                                 |
| **Interview Story Bank** | Accumulates STAR+Reflection stories across evaluations -- 5-10 master stories you can adapt to the behavioral questions you get                        |
| **Negotiation Scripts**  | Salary negotiation frameworks, geographic discount pushback, competing offer leverage                                                    |
| **Application Email Drafts** | Formal recruiter/referral/cold application emails from a report or pasted JD, with subject line, attachment checklist, source-backed fit points, and a profile-driven contact block. Draft-only -- career-fetch never sends, submits, or clicks anything. |
| **Portal Scanner**       | 180+ companies pre-configured (Anthropic, OpenAI, ElevenLabs, Retool, n8n...) + custom web-search queries across Ashby, Greenhouse, Lever, Wellfound |
| **Funded Company Discovery** | Review-first `npm run company:funded` script surfaces recently funded companies and source diagnostics from structured public feeds without editing your data |
| **Batch Processing**     | Parallel evaluation with headless Claude Code workers (`claude -p`), each limited to the named career-fetch scripts                                                             |
| **Web UI**               | Local browser app (127.0.0.1 only) to browse the pipeline, change statuses, triage the inbox and generate PDFs                            |
| **Pipeline Integrity**   | Automated merge, dedup, status normalization, health checks                                                                              |
| **Interview Suite**      | Time-blocked prep plans, practice sessions with feedback, post-interview debriefs ([`interview/`](modes/interview/README.md)), and a company red-flag detector ([`interview-redflag`](modes/interview-redflag.md)) |
| **Offer Stage**          | Contract reading companion -- clause walk plus a lawyer question list ([`offer-prep`](modes/offer-prep.md)) -- and a desired/advertised/actual salary-gap analyzer (`salary-gap.mjs`) |
| **Follow-ups & Replies** | Follow-up cadence calculator and seeded reminders (`followup-cadence.mjs`, `followup-seed.mjs`); turn them off with `follow_ups.enabled: false` in `config/profile.yml`; employer reply classification into tracker updates ([`reply-watch`](modes/reply-watch.md)) |
| **Plugin System**        | Opt-in integrations (Gmail, Notion, Apify + a community registry), disabled by default -- see [docs/PLUGINS.md](docs/PLUGINS.md)        |
| **LinkedIn job alerts**  | Paste a LinkedIn alert email on the dashboard or with `node linkedin-import.mjs`. No Google account. See [docs/LINKEDIN_JOBS.md](docs/LINKEDIN_JOBS.md) |

</details>

## How It Works

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/how-it-works-dark.svg"><img src="docs/how-it-works-light.svg" alt="How it works: you paste a job URL or description. Archetype Detection classifies it as LLMOps, Agentic, PM, SA, FDE or Transformation. The A-H Evaluation reads resume.md and covers match, gaps, comp research, STAR stories and legitimacy. It produces a report (reports/*.md), the tailored CV in the format set by cv.output_format — a PDF by default — and a tracker entry (data/applications.md)." width="760"></picture></p>

## Quick Start

```bash
git clone https://github.com/cyhsu/career-fetch.git career-fetch
cd career-fetch
npm ci --ignore-scripts                      # exact versions from package-lock.json, no install scripts
npx --no-install playwright install chromium # only needed for PDF generation
claude   # or codex / agy / grok — open your AI CLI here
```

**On first launch, career-fetch walks you through setup (your CV, profile and target roles) just by chatting. Nothing to edit by hand.**

Then ask your CLI to adapt the system to you: "Change the archetypes to backend engineering roles", "Add these 5 companies to portals.yml", "Update my profile with this CV I'm pasting". Paste a job URL or JD text to run the full pipeline. On a non-Debian/Ubuntu Linux distro, install Chromium's system libraries with your package manager if PDF generation fails to launch the browser.

LinkedIn job alerts: paste the email. No Google account. See [docs/LINKEDIN_JOBS.md](docs/LINKEDIN_JOBS.md).

### Install as a plugin

| CLI | Install |
| --- | --- |
| Claude Code | `/plugin marketplace add cyhsu/career-fetch` then `/plugin install career-fetch@career-fetch` ([docs/CLAUDE_PLUGIN.md](docs/CLAUDE_PLUGIN.md)) |
| Codex | The `.codex-plugin/` manifest in this repository ([docs/CODEX.md](docs/CODEX.md)) |
| Antigravity | The `antigravity-directory/` package ([antigravity-directory/README.md](antigravity-directory/README.md)) |
| Grok | No plugin: use the clone above |

### Updating

career-fetch never updates itself. When you want a newer version:

```bash
git pull
npm ci --ignore-scripts
```

Your CV, profile, tracker and reports are gitignored, so `git pull` never touches them ([DATA_CONTRACT.md](DATA_CONTRACT.md)).

> **The system is designed to be customized by your AI coding CLI itself.** Modes, archetypes, scoring weights, negotiation scripts -- just ask it to change them. It reads the same files it uses, so it knows exactly what to edit.

See [docs/SETUP.md](docs/SETUP.md) for the full setup guide and [docs/SUPPORTED_CLIS.md](docs/SUPPORTED_CLIS.md) for how to run career-fetch in each supported CLI.

## Usage

Paste a job URL or description into your AI CLI. career-fetch checks that a linked posting is still live (pasted text has no link to check), scores it against your CV, writes a report, tailors your CV (a PDF by default) and adds a row to your tracker. That covers most days. Everything else is a mode you ask for by name. If a posting can't be read, the pipeline stops and asks you to paste the text or share a screenshot.

### Asking for a mode

| CLI | How you ask for `scan` |
| --- | --- |
| Claude Code, Antigravity CLI (`agy`), Grok Build CLI | `/career-fetch scan` |
| Codex | Plain language: "Run the career-fetch scan mode" |

`/career-fetch` with nothing after it shows the command menu in the CLIs that use it. Plain language works in every supported CLI. As a Claude Code plugin, the command is `/career-fetch:career-fetch`.

All of them share one router, `.agents/skills/career-fetch/SKILL.md`, and the same `modes/*.md` files, so every CLI routes a request the same way (browser-heavy modes also need Playwright tools). Slash commands are not guaranteed in Codex: ask in plain language, or run one prompt headless with `codex exec "Evaluate this JD with career-fetch auto-pipeline: https://company.com/jobs/123"` ([docs/CODEX.md](docs/CODEX.md)). How to run it in each supported CLI, headless commands where a CLI has one, and per-CLI setup notes are in [docs/SUPPORTED_CLIS.md](docs/SUPPORTED_CLIS.md).

### The everyday commands

| Command | What it does |
| --- | --- |
| *paste a URL or JD* | Full pipeline: liveness check (URLs only), A-G evaluation plus H at high scores, report, tailored CV (PDF by default), tracker row |
| `scan` | Scan your portals for new postings and add them to the inbox (`data/pipeline.md`) |
| `pipeline` | Work through the URLs waiting in the inbox (the standard and premium tiers may skip obvious mismatches) |
| `apply` | Fill an application form with you, field by field. It stops before Submit |
| `auto-apply` | Fill and submit an application for you (opt-in, by name only; score floor and daily cap in `config/profile.yml`) |
| `tracker` | Where every application stands |
| `followup` | Which applications are due a follow-up, with drafts |

<details>
<summary><b>All commands, by stage of the search</b></summary>

`oferta`, `ofertas` and `contacto` keep their original Spanish names: offer, offers, contact.

**Find roles**

| Command | What it does |
| --- | --- |
| [`scan`](modes/scan.md) | Scan portals and discover new offers |
| [`discover`](modes/discover.md) | Resolve a list of company names to scannable ATS boards. Previews by default; adds them to `portals.yml` only with `--write` (zero-token) |
| [`pipeline`](modes/pipeline.md) | Process pending URLs from the inbox (`data/pipeline.md`) |
| [`capture`](modes/capture.md) | Record a posting in the inbox (plus its JD text when you have it) without evaluating it. For "save this for later" |
| [`triage`](modes/triage.md) | Fast first-pass go/no-go score from `modes/_brief.md`, before a full evaluation (writes no files) |
| [`batch`](modes/batch.md) | Evaluate many postings with headless workers (parallel with Claude, one at a time with other CLIs) |
| [`titles`](modes/titles.md) | Suggest adjacent job titles from your CV to broaden the search |

**Evaluate a role**

| Command | What it does |
| --- | --- |
| *paste a URL or JD* | [Auto-pipeline](modes/auto-pipeline.md): evaluation + report + tailored CV (PDF by default) + tracker entry |
| [`oferta`](modes/oferta.md) | Evaluation only, Blocks A to G plus H at high scores (no PDF) |
| [`ofertas`](modes/ofertas.md) | Compare and rank several offers |
| [`deep`](modes/deep.md) | Deep research prompt about the company |
| [`eu-swe`](modes/regional/eu-swe.md) | Calibrate a European software-engineering application before CV, apply or interview |

**Apply**

| Command | What it does |
| --- | --- |
| [`prepare-resume`](modes/prepare-resume.md) | ATS-optimized CV as a PDF for one posting (alias: `pdf`) |
| [`prepare-all`](modes/prepare-all.md) | Tailored CV, cover letter and drafted answers for one posting. No browser, nothing submitted |
| [`ats`](modes/ats.md) | ATS-friendliness check of a generated CV: score and fixable issues |
| [`text`](modes/text.md) | Tailored CV as markdown (mirrors `resume.md`, no PDF) |
| [`latex`](modes/latex.md) | Export the CV as LaTeX/Overleaf `.tex` |
| [`latex-tex`](modes/latex-tex.md) | Tailor your own `resume.tex` in place (opt-in; `resume.md` stays the default) |
| [`cover`](modes/cover.md) | Cover letter, from a pasted JD or an evaluated report (`cover {slug}`) |
| [`email`](modes/email.md) | Formal application email draft. Draft-only: never sends, submits or clicks |
| [`proposal`](modes/proposal.md) | Job/Upwork proposal as markdown. Draft-only: never submits |
| [`contacto`](modes/contacto.md) | Find the hiring manager, recruiter or a peer, and draft a LinkedIn message |
| [`gambit`](modes/gambit.md) | Pitch a role a company has not posted: research an evidenced need, then draft the role, CV, cover letter and pitch. Draft-only: never sends |
| [`apply`](modes/apply.md) | Live application assistant (Playwright from this checkout). Does not submit |
| [`auto-apply`](modes/auto-apply.md) | Fill and submit an application without review. Opt-in by name only: score floor, daily cap, screenshots before and after; stops at CAPTCHA, login or an unanswered question |

**Interview**

| Command | What it does |
| --- | --- |
| [`interview-prep`](modes/interview-prep.md) | Company-specific interview prep document |
| [`interview/plan`](modes/interview/plan.md) | Time-blocked prep plan for an upcoming interview |
| [`interview/practice`](modes/interview/practice.md) | Practice interview, one question at a time, with feedback |
| [`interview/debrief`](modes/interview/debrief.md) | Post-interview debrief: close gaps, predict the next round |
| [`interview-redflag`](modes/interview-redflag.md) | Analyze an employer's warning signs before you join |

**After you apply**

| Command | What it does |
| --- | --- |
| [`tracker`](modes/tracker.md) | Application status overview |
| [`followup`](modes/followup.md) | Follow-up cadence: flag overdue applications, generate drafts |
| [`reply-watch`](modes/reply-watch.md) | Classify employer replies and suggest tracker updates |
| [`outcome`](modes/outcome.md) | Record an application's outcome and archive its artifacts |
| [`offer-prep`](modes/offer-prep.md) | Read a received offer or contract with you: clause walk and questions for a lawyer (not legal advice) |

**Your profile and CV**

| Command | What it does |
| --- | --- |
| [`interview`](modes/interview.md) | Profile setup: an interactive interview about your experience that builds your CV and profile (not interview practice) |
| [`intake`](modes/intake.md) | Build or enrich your profile from files in `documents/` (master CV, LinkedIn export). Nothing is written without your confirmation |
| [`master-profile`](modes/master-profile.md) | Import, review and validate your Master Career Profile, and prepare selected facts as CV bullets |
| [`add`](modes/add.md) | Add a project, paper or role to your CV (fetch, preview, confirm) |
| [`expand`](modes/expand.md) | Discover competencies missing from your CV, from your profile links |
| [`retro`](modes/retro.md) | Review this session and keep what you taught it as rules (writes only the ones you accept) |

**Improve your targeting**

| Command | What it does |
| --- | --- |
| [`patterns`](modes/patterns.md) | Analyze rejection patterns and improve targeting |
| [`calibrate`](modes/calibrate.md) | Check whether your evaluation scores predict your real outcomes. Advisory: never changes scoring |
| [`upskill`](modes/upskill.md) | Skill-gap analysis across your evaluated reports |
| [`training`](modes/training.md) | Evaluate a course or certification against your North Star |
| [`project`](modes/project.md) | Evaluate a portfolio project idea |
| [`ideas`](modes/ideas.md) | Project and certification ideas (free & paid) to close a JD's skill gaps |

**System**

| Command | What it does |
| --- | --- |
| [`agent-inbox`](modes/agent-inbox.md) | Queue requests for the next session, and work through them then (`data/agent-inbox.md`). `inbox` works too |

</details>

## Pre-configured Portals

The scanner comes with **180+ companies** ready to scan and **40+ search queries** across major job boards. Copy `templates/portals.example.yml` to `portals.yml` and add your own:

**AI Labs:** Anthropic, OpenAI, Mistral, Cohere, LangChain, Pinecone
**Voice AI:** ElevenLabs, PolyAI, Parloa, Hume AI, Deepgram, Vapi, Bland AI
**AI Platforms:** Retool, Airtable, Vercel, Temporal, Glean, Arize AI
**Contact Center:** Ada, LivePerson, Sierra, Decagon, Talkdesk, Genesys
**Enterprise:** Salesforce, Twilio, Gong, Dialpad
**LLMOps:** Langfuse, Weights & Biases, Lindy, Cognigy, Speechmatics
**Automation:** n8n, Zapier, Make.com
**European:** Factorial, Attio, Tinybird, Clarity AI, Travelperk

**Job boards searched:** 55+ provider modules cover ATS APIs, board-wide feeds, XML/RSS feeds, markdown feeds, and local parsers. See [Supported job boards](docs/SUPPORTED_JOB_BOARDS.md) for the full table.

Keep the list current: `portals.yml` is designed to stay live, not be a one-time setup file. See [Keeping portals.yml live](docs/KEEPING_PORTALS_LIVE.md) for the house rule that adds new companies automatically and the commands to validate the file after every change.

By default `node scan.mjs` (a.k.a. `npm run scan`) trusts what each ATS feed returns. Some companies leave stale postings in their public API even after the role is closed, so those expired entries can leak into `pipeline.md`. Pass `--verify` to launch Playwright after the API pass and drop expired postings before they hit the pipeline:

```bash
node scan.mjs --verify          # zero-token discovery + Playwright liveness check
```

The verification is sequential and only runs against new offers (after dedup), so the cost stays bounded.

## Web UI

A local web app for browsing your pipeline, changing statuses, triaging the inbox and generating CVs. It reads and writes the same files as the CLI, listens only on 127.0.0.1, and sends your data nowhere.

```bash
npm --prefix web ci --ignore-scripts   # once
npm run ui                             # start it and open the browser
```

`npm run ui` runs the development server, which compiles each page on first visit; for day-to-day use, install it as a login service (`node web/scripts/web-service.mjs install`), which serves a production build. It is alpha and opt-in: nothing runs unless you start it. Details, flags and the login-service option are in [`web/README.md`](web/README.md) and [`docs/WEB_UI.md`](docs/WEB_UI.md).

## Project Structure

```
career-fetch/
├── AGENTS.md                    # Canonical agent instructions (all CLIs)
├── CLAUDE.md                    # Claude Code wrapper (imports AGENTS.md)
├── CODEX.md                     # Codex wrapper (imports AGENTS.md)
├── GEMINI.md                    # Legacy no-op guard to avoid Antigravity duplicate context
├── resume.md                        # Your CV (create this)
├── article-digest.md            # Your proof points (optional)
├── config/
│   └── profile.example.yml      # Template for your profile
├── modes/                       # Skill modes
│   ├── _shared.md               # Shared scoring rules (system file)
│   ├── _profile.md              # Your archetypes and framing (customize this)
│   ├── oferta.md                # Single evaluation
│   ├── pdf.md                   # PDF generation
│   ├── cover.md                 # Cover letter generation
│   ├── email.md                 # Formal application email drafts
│   ├── scan.md                  # Portal scanner
│   ├── batch.md                 # Batch processing
│   └── ...
├── templates/
│   ├── cv-template.html         # ATS-optimized CV template
│   ├── portals.example.yml      # Scanner config template
│   └── states.yml               # Canonical statuses
├── batch/
│   ├── batch-prompt.md          # Self-contained worker prompt
│   └── batch-runner.sh          # Orchestrator script
├── data/                        # Your tracking data (gitignored)
├── reports/                     # Evaluation reports (gitignored)
├── output/                      # Generated PDFs (gitignored)
├── fonts/                       # Space Grotesk + DM Sans
├── docs/                        # Setup, customization, budget guide, architecture
└── examples/                    # Sample CV, report, proof points
```

## External Data Directory (Optional)

By default, user-layer data (such as `resume.md`, `portals.yml`, and `data/` / `reports/` / `output/` folders) lives inside the project root folder. 

To separate your personal data from the code (making it easier to switch branches, pull updates, or test multiple profiles), you can configure an external data directory using the following precedence:

1. **Environment Variables:** Set the `CAREER_OPS_ROOT` or `CAREER_OPS_DATA_DIR` environment variable:
   ```bash
   export CAREER_OPS_ROOT=~/my-career-data
   ```
2. **Marker File:** Create a `.career-ops-data` file in the repository root containing the path to your data directory.
3. **Default:** Defaults to the repository root.

Once resolved, all user files are resolved and written relative to that folder, while prompt files and scripts continue to resolve relative to the repository. 

- **Tracker Override:** You can also set `CAREER_OPS_TRACKER` to override the applications tracker file path directly.
- **Writes:** All write operations (such as merges) canonically target `{DATA_ROOT}/data/applications.md`.
- **Scanner config:** `portals.yml` is read and validated at `{DATA_ROOT}/portals.yml`, so `node validate-portals.mjs` checks the same file `scan.mjs` reads.
- **Generated documents:** tailored CVs and cover letters are written under `{DATA_ROOT}/output/`, and the PDF manifest that links them to a report lives at `{DATA_ROOT}/data/pdf-index.tsv`. While `CAREER_OPS_TRACKER` is unset, the tracker workspace that bounds those writes is the data root, not the checkout.
- **PDFs under a tracker override:** `generate-pdf.mjs` resolves `CAREER_OPS_TRACKER` before it derives the workspace, so with the override set the workspace is the folder that holds that tracker (or the folder above it, when the tracker sits in a `data/` folder). The CV's HTML and every PDF must then sit inside that workspace, and the manifest moves to its `data/pdf-index.tsv`. Cover letters still target `{DATA_ROOT}/output/`, so they are refused when that folder falls outside the tracker's workspace.
- **Code layer stays put:** `node_modules/`, `providers/`, `modes/` and the scripts themselves always resolve against the repository, never the data root.

The web UI, Node.js scripts, and AI agent modes all automatically respect this resolution hierarchy.

## Tech Stack

![Node.js](https://img.shields.io/badge/Node.js-339933?style=flat&logo=node.js&logoColor=white)
![Playwright](https://img.shields.io/badge/Playwright-2EAD33?style=flat&logo=playwright&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-000000?style=flat&logo=next.js&logoColor=white)

Supported CLIs: Claude Code, Codex, Antigravity CLI, Grok Build CLI.

## FAQ

**What is career-fetch?**
career-fetch is an open-source AI job search that runs locally in your AI coding CLI (Claude Code, Codex, Antigravity or Grok) and leaves every decision to you. It evaluates job offers against your CV, generates ATS-tailored PDFs, finds the right person to contact, and tracks everything in one place. It began as a copy of [career-ops](https://github.com/career-ops-hq/career-ops) and is maintained independently (see [NOTICE](NOTICE)).

**Can the tailored CV invent things?**
It must not, and the prompts say so: reformulate, never fabricate. `generate-pdf` blocks a CV whose numbers or facts are missing from your sources, unless you pass `--skip-fact-check`. The `pdf` mode also runs `cv-title-check.mjs`, which compares each job title in the tailored CV with the title resume.md gives the same job (matched by company and dates) and asks you to keep or revert any that differ. It warns rather than blocks, because reframing a title is sometimes your call. Nothing judges rewording yet: [#1411](https://github.com/career-ops-hq/career-ops/issues/1411) (fail-closed faithfulness check) tracks that. Until then, read every CV before you send it. The [Legal Disclaimer](LEGAL_DISCLAIMER.md) says the same in longer words.

**Can I run career-fetch for free, or on a cheaper / local model?**
Yes. Antigravity CLI has a free tier ([docs/FREE_TIER.md](docs/FREE_TIER.md)), and the budget guide covers cheaper models and local endpoints. See [docs/RUNNING_ON_A_BUDGET.md](docs/RUNNING_ON_A_BUDGET.md) for the full setup.

**I pay for Claude Pro/Max but career-fetch is burning API credits. Why?**
Because an `ANTHROPIC_API_KEY` in your environment takes precedence over your logged-in subscription: the CLI uses the key and bills per token. Run `echo $ANTHROPIC_API_KEY`, and if it prints anything, remove it from your shell profile, restart the terminal and run `/login`. Batch mode is the exception, since `claude -p` workers do not use the interactive login: run `claude setup-token` once and export the result as `CLAUDE_CODE_OAUTH_TOKEN`. Full walkthrough in [docs/RUNNING_ON_A_BUDGET.md](docs/RUNNING_ON_A_BUDGET.md#2b-already-paying-for-a-subscription-make-sure-you-are-using-it).

**Which AI CLIs does career-fetch work with?**
Claude Code, Codex, Antigravity CLI and Grok Build CLI. All four run every mode interactively; batch runs on Claude Code only, because it is the one CLI that can limit a headless worker to named scripts ([docs/SUPPORTED_CLIS.md](docs/SUPPORTED_CLIS.md)).

**Does career-fetch update itself?**
No. It never checks for or downloads a newer version. To update, run `git pull` and `npm ci --ignore-scripts`, after reading what changed.

**How do I install career-fetch on Windows?**
career-fetch runs on Windows. Platform-specific setup and the known sharp edges (Git Bash discovery, line endings, Task Scheduler) are in [docs/WINDOWS.md](docs/WINDOWS.md). If skills fail to load with a symlink error during install, the fix is in [docs/FAQ.md](docs/FAQ.md). Full steps are in [docs/SETUP.md](docs/SETUP.md). On NixOS, use the flake dev shell instead of installing Playwright's browsers; see [docs/NIXOS.md](docs/NIXOS.md).

**Does career-fetch auto-apply to jobs for me?**
Only when you ask it to, by name. career-fetch is a filter, not a spray-and-pray auto-applier. The AI evaluates, ranks and drafts; you review and decide, and you press Submit. The one exception is `auto-apply`: you start it for the postings you name, and it submits only roles at or above your score floor (4.0 by default), at most your daily cap (30 by default), with a screenshot before and after each submission.

**Is career-fetch free and open source?**
Yes. The code is MIT, the employer data in [`employers/`](employers/) is CC BY 4.0, and there is no paid tier.

## Disclaimer

**career-fetch is a local, open-source tool, NOT a hosted service.** By using this software, you acknowledge:

1. **You control your data.** Your CV, contact info, and personal data stay on your machine and are sent directly to the AI provider you choose (Anthropic, OpenAI, etc.). We do not collect, store, or have access to any of your data.
2. **You control the AI.** The default prompts instruct the AI not to auto-submit applications, but AI models can behave unpredictably. If you modify the prompts or use different models, you do so at your own risk. **Always review AI-generated content for accuracy before submitting.**
3. **You comply with third-party ToS.** You must use this tool in accordance with the Terms of Service of the career portals you interact with (Greenhouse, Lever, Workday, LinkedIn, etc.). Do not use this tool to spam employers or overwhelm ATS systems.
4. **No guarantees.** Evaluations are recommendations, not truth. AI models may hallucinate skills or experience. The authors are not liable for employment outcomes, rejected applications, account restrictions, or any other consequences.

See [LEGAL_DISCLAIMER.md](LEGAL_DISCLAIMER.md) for full details. This software is provided under the [MIT License](LICENSE) "as is", without warranty of any kind.

## Contributing and community

- **Questions and ideas:** [GitHub Discussions](https://github.com/cyhsu/career-fetch/discussions)
- **Bugs and feature requests:** [Issues](https://github.com/cyhsu/career-fetch/issues)
- **Contributing:** [CONTRIBUTING.md](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [Governance](GOVERNANCE.md)
- **Security:** report privately, see [SECURITY.md](SECURITY.md)

## License

Code is [MIT](LICENSE); data in [`employers/`](employers/) is [CC BY 4.0](employers/LICENSE); fonts are under the SIL Open Font License. career-fetch keeps the career-ops copyright notice its MIT license requires; [NOTICE](NOTICE) lists what came from where.
