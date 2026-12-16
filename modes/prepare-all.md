# Mode: prepare-all — Every Application Material, Nothing Submitted

Prepares everything one posting's application needs, without opening the application form (#16): the tailored CV, a cover letter and drafted answers. Nothing is filled into a form, sent or submitted, and the tracker status does not change. To fill the form next, run `apply` (stops before Submit) or `auto-apply` (submits, opt-in).

**Unattended runs** (`modes/_shared.md` → **Unattended runs**): each step follows its own mode's **Unattended runs** rule. A step that ends with a `needs_confirmation` line ends this run with that same line, after the steps before it have written their files.

## Steps

1. **Posting and report.** Resolve the posting to its report with `node find.mjs {company|report#}`. With no report, run the `auto-pipeline` evaluation first (it follows `modes/_offer-verification.md`), then continue with that report. Below 4.0/5, say that you recommend against applying (AGENTS.md → Ethical Use) and continue only if the user confirms.
2. **CV.** Run `modes/prepare-resume.md` for this report: the tailored CV and its PDF.
3. **Cover letter.** Run `modes/cover.md` in slug mode for the same report, unless the user said they do not want one.
4. **Draft answers.** Collect the questions: the ones the user pasted, plus any the JD itself asks applicants to answer. With none, draft the common set: why this role, why this company, a relevant project or achievement, and availability or notice period. Draft them with the rules in `modes/apply.md` → **Step 7 — Generate responses** (read that section by range): proof points and stories from the report, a figure only when a primary file holds it, and every legal, demographic, work-authorization, sponsorship, salary, relocation or self-identification answer taken from `config/profile.yml` or left as "Ask candidate: …". Write them into the report's `## H) Draft Application Answers (draft)` section, replacing only that section; create it in its template position (`modes/oferta.md`) when the report has none.
5. **Summary.** List what was prepared, with paths: the report, the CV PDF, the cover letter, the answers section, and every answer still marked "Ask candidate". End with the next step: `apply` or `auto-apply` for this report.
