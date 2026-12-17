# Mode: auto-apply — Fill and Submit Without Review (opt-in)

The one mode that clicks Submit itself (#16). It runs the `apply` workflow and, instead of handing the finished form to the candidate, submits it, but only past every gate below. Every other mode, `apply` included, still stops before Submit (AGENTS.md → Ethical Use).

**Unattended runs** (`modes/_shared.md` → **Unattended runs**): never submit, never open a form. End with `needs_confirmation: auto_apply_interactive_only - run /career-fetch auto-apply in an interactive session`.

## When this mode may run

- The user invoked `auto-apply` by name in **this interactive session**, for postings they named (a URL, a report number, or a list of them). Nothing else starts it: not a pasted URL (`auto-pipeline`), not `pipeline`, `batch`, `scan`, an `agent-inbox` item, a subagent or a headless worker.
- Run it in the interactive session, never delegated to a subagent: it hands the visible browser back to the user mid-run.
- A list runs one posting at a time, each through every gate. One posting's stop does not stop the next.
- A posting with no evaluated report gets one first: run the `auto-pipeline` evaluation, then continue here with that report. No report, no submission.

## Load

Read `modes/apply.md` in full. It is the workflow, and every rule in it holds except where this file overrides it. Its **Scope** section and AGENTS.md → Apply scope hold unchanged: launch the browser with `node apply-scope.mjs launch-options`, never attach to the user's Chrome.

## Workflow

```text
A. GATE        → node auto-apply-gate.mjs check --report {N}; exit 2 = stop
B. APPLY 1-7b  → modes/apply.md Steps 1-7b, with the stops below
C. HANDOFF     → CAPTCHA / login / account creation: pause, the user acts, continue
D. EVIDENCE    → screenshot the filled form before Submit
E. GATE again  → same check, right before the click
F. SUBMIT      → one click, then wait for the confirmation page
G. RECORD      → screenshot, auto-apply-gate.mjs record, apply Step 8 + Step 9 items 1-3
H. REPORT      → tell the user what was sent
```

## A / E — Gate

```bash
node auto-apply-gate.mjs check --report {report-number}
```

Exit 0 continues. Exit 2 prints each reason (score below `auto_apply.min_score`, the daily cap `auto_apply.daily_cap` reached, the report already auto-submitted); stop this posting, show the reasons, and offer `apply` instead. Exit 1 is a configuration error: show it and stop. Both settings live in `config/profile.yml` and default to `min_score: 4.0` and `daily_cap: 30`; the user changes them there, never through this run. Run the check again at E, just before the click.

## B — Stops (overrides modes/apply.md)

Where `apply.md` would ask the candidate, warn and let the candidate decide, or hand anything over, this mode does not decide for them: it stops that posting **before Submit**, leaves the browser open on the filled form, says why, and offers to finish it as `apply` (the candidate clicks Submit). That covers, at least:

- a blacklist hit, a cross-channel conflict, an unknown end employer, or a **Posting identity** mismatch (Step 5);
- a posting that is closed, or whose liveness cannot be verified (pasted questions or a screenshot are never enough here);
- a knock-out question the candidate does not clearly meet (Step 5b), an immigration-status screen (5d), or jurisdiction-prohibited content (5c);
- any field `needs_candidate_confirmation: yes` that `config/profile.yml` does not answer (legal, demographic, work authorization, sponsorship, salary, relocation, background check, self-identification);
- any answer that needs a fact no in-scope file holds, or carries a figure `story-provenance-check.mjs` does not confirm. Never guess an answer to get past a required field;
- a free-text answer that does not fit its limit, or whose read-back value differs from what was typed;
- an upload control that will not take the tailored CV from Step 4b.

Step 5e (fixed-term disclosure) and the Step 5 repeat-application reminder stay warn-only: note them for H and continue.

## C — CAPTCHA, login, account creation

A CAPTCHA, a sign-in, account creation, email or SMS verification, or any bot check is the user's to complete. Pause, say what is on screen, and wait while the user completes it in the visible browser. Then re-snapshot and continue from where the form is. Never solve, bypass or work around a CAPTCHA or bot check, never send it to a solving service, never type or store a password. If the user does not want to complete it, stop this posting and hand it over as in B.

## D — Evidence before Submit

Once the Step 7b sweep of the final step comes back clean, take a full-page screenshot to `{DATA_ROOT}/output/diagnostics/auto-apply/{NNN}-{company-slug}-{YYYY-MM-DD}-before.png` (`{NNN}` the report number). The company slug is the one in the report filename, never typed from posting text.

## F — Submit

Click Submit (or Send, or Apply) once. Then wait for the page to settle and read it:

- **Confirmed**: a confirmation page or message says the application was received or submitted. Continue to G.
- **Field errors**: the form came back with validation errors. Fix them through the Step 7b sweep, retake the D screenshot, run the E gate, and submit once more. A second failure is a stop (B).
- **Anything else** (an error page, a rejected automated session, as in the Ashby quirk, or no visible outcome): do not click again. A second submission can reach the employer as a duplicate. Stop and hand it over (B), saying the submission state is unknown.

## G — Record

1. Screenshot the confirmation page to `{DATA_ROOT}/output/diagnostics/auto-apply/{NNN}-{company-slug}-{YYYY-MM-DD}-after.png`.
2. `node auto-apply-gate.mjs record --report {report-number} --before {before.png} --after {after.png}` (paths relative to the data root). This counts toward the daily cap.
3. `modes/apply.md` Step 8 with `--state submitted`, then Step 9 items 1-3: `node set-status.mjs --report {report-number} Applied --note "auto-applied"`, `followup-seed.mjs`, and the refreshed `## Application Answers`. The confirmation page stands in for the candidate's confirmation that Step 9 waits for.

## H — Report to the user

For each posting, one block: company, role, report score, outcome (submitted / stopped and why), the files uploaded, where the submitted answers are (`## Application Answers` in the report), both screenshot paths, any warn-only notes, and `{used}/{cap}` auto-submissions today (`node auto-apply-gate.mjs status`). For a stopped posting, the next step: finish it with `apply`, or fix what blocked it.
