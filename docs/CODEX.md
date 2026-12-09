# Codex Guide

Career-ops supports Codex through the same shared router used by the other CLI integrations.

## How Codex maps to career-fetch

- `AGENTS.md` is the shared instruction source.
- Root `CODEX.md` is the thin Codex wrapper that imports `AGENTS.md`.
- This file is the human-facing guide for running career-fetch workflows from Codex.

## Interactive Codex

Start Codex in the repository root:

```bash
cd career-fetch
codex
```

Codex may not expose a native `/career-fetch` slash command. When it does not, ask for the same workflow in plain language:

```text
Evaluate this JD with career-fetch auto-pipeline: https://company.com/jobs/123
Run the career-fetch scan mode and summarize new matches.
Run the career-fetch pipeline mode for data/pipeline.md.
Run the career-fetch pdf mode for the latest evaluated role.
Run the career-fetch email mode for the latest evaluated role. Draft only; never sends, submits, or clicks.
Run the career-fetch tracker mode and summarize the current statuses.
```

## One-shot workers

For single commands or batch workers, use `codex exec`:

```bash
codex exec "Evaluate this JD with career-fetch auto-pipeline: https://company.com/jobs/123"
codex exec "Run career-fetch scan mode in this repo and summarize new matches."
codex exec "Run career-fetch pipeline mode for data/pipeline.md."
codex exec "Run career-fetch pdf mode for the latest evaluated role."
codex exec "Run career-fetch email mode for the latest evaluated role. Draft only; do not send, submit, or click anything."
codex exec "Run career-fetch tracker mode and summarize the current statuses."
```

## Notes

- If your Codex environment exposes slash commands, the shared `/career-fetch` router semantics still apply.
- If it does not, use the same mode names through prompts or `codex exec`.
- Browser-heavy flows such as `scan`, `pipeline`, and `apply` still depend on Playwright browser tools being available in the active agent setup.
