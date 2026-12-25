import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createJob, inputDigests, postingFingerprint, updateJob } from "../../../lib/automation/state.mjs";

const dataRoot = resolve(`.automation-web-${randomUUID()}`);
mkdirSync(dataRoot, { mode: 0o700 });
try {
  delete process.env.CAREER_OPS_TRACKER;
  const jd = "Fictional Web rehearsal for deterministic local testing of the automation view.";
  const inputs = inputDigests({
    resume: "", profile: "", contact: "", evidence: "", experience: "", template: "",
    answers: "fictional-private-answer", questions: "", jd,
  });
  await createJob({
    dataRoot, job_id: "offline-tab-test", report_num: 29, inputs,
    fingerprint: postingFingerprint("https://example.invalid/29", inputs.jd),
  });
  const url = "https://example.invalid/31";
  const job = await createJob({
    dataRoot, job_id: "offline-low-fit", report_num: 31, inputs,
    fingerprint: postingFingerprint(url, inputs.jd),
  });
  mkdirSync(join(dataRoot, "reports"));
  const report = "reports/031-fictional-2026-12-17.md";
  writeFileSync(join(dataRoot, report), `# Evaluation: Fictional — Tester\n**URL:** ${url}\n**Score:** 3.99/5\n\n## Job Description (archived verbatim)\n\n${jd}\n`);
  writeFileSync(join(dataRoot, "data/applications.md"), [
    "| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |",
    "|---|---|---|---|---|---|---|---|---|---|",
    `| 7 | 2026-12-17 | Fictional | Tester | 3.99/5 | Evaluated | ❌ | [031](../${report}) | | ${url} |`,
  ].join("\n"));
  await updateJob({ dataRoot, job_id: job.job_id, revision: job.revision, action: "recover", inputs });
  console.log(dataRoot);
} catch (error) {
  rmSync(dataRoot, { recursive: true, force: true });
  throw error;
}
