import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { careerOpsRoot, pdfPathStatusForReport, rootScript } from "@/lib/career-fetch";
import { readWorkerPolicy, scopedWorkerPrompt } from "@/lib/run-prompts.mjs";
import { getProfilePath } from "@/lib/core/profile-path.mjs";
import { atomicWrite } from "@/lib/core/safe-write";
import { runPlanner } from "@/lib/apply/planner";
import type { CliSpec } from "@/lib/clis";
import { canReview, parseReview as parseAssessment, reviewEnabled, reviewPrompt, reviewVersion } from "@/lib/cv-review-contract.mjs";
import { readPlanUsage } from "@/lib/claude-plan-usage.mjs";
import { loadStudioReference } from "@/lib/cv-studio/server";

type Reviewer = { spec: CliSpec; binPath: string };
type Issue = {
  paragraph: number; original: string; missingEvidence: string;
  severity: "minor" | "major" | "critical"; suggestion: string;
};
export type CvReview = {
  verdict: "revise" | "clear" | "unavailable"; notes: string;
  version?: string; scope?: "full"; issues?: Issue[];
};
export { reviewEnabled };

function optionalText(file: string) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

export function parseReview(text: string, expected?: { version: string; paragraphs: string[] }): CvReview {
  return parseAssessment(text, expected) as CvReview;
}

// An advisory Web assessment never grants T01 approval or applies edits.
export async function reviewCv(cli: Reviewer, tailored: string, jd: string, run = runPlanner,
  options: { planUsage?: () => Promise<unknown>; current?: () => boolean; pdf?: string } = {}): Promise<CvReview> {
  const root = careerOpsRoot();
  if (!reviewEnabled(root) || !canReview(cli)) return { verdict: "unavailable", notes: "Enable review and choose an enforced read-only CLI." };
  try {
    const { reviewCall } = await import(/* webpackIgnore: true */ pathToFileURL(rootScript("lib/automation/review")).href);
    const guardModule: { guard: (text: string) => { clean: string } } =
      await import(/* webpackIgnore: true */ pathToFileURL(rootScript("posting-guard")).href);
    const policy = readWorkerPolicy(root);
    const loadSources = () => ({
      resume: fs.readFileSync(path.join(root, "resume.md"), "utf8"),
      profile: optionalText(getProfilePath(root)),
      narrative: optionalText(path.join(root, "modes", "_profile.md")),
      articles: optionalText(path.join(root, "article-digest.md")),
    });
    const sources = loadSources();
    if (!tailored.trim() || !sources.resume.trim()) return { verdict: "unavailable", notes: "Missing CV evidence." };
    const cleanJd = guardModule.guard(jd).clean.trim();
    if (!cleanJd) return { verdict: "unavailable", notes: "JD unavailable. Check alignment manually." };
    const paragraphs = tailored.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const version = reviewVersion({ paragraphs, sources, jd: cleanJd, pdf: options.pdf });
    const prompt = reviewPrompt({ version, paragraphs, jd: cleanJd, sources });
    const current = () => reviewEnabled(root) && JSON.stringify(sources) === JSON.stringify(loadSources())
      && (options.current?.() ?? true);
    const result = await reviewCall({
      dataRoot: root, job_id: randomUUID(), step: "review", current,
      budget: { source: "manual", billing: "subscription", readPlanUsage: options.planUsage
        ?? (() => cli.spec.id === "claude" ? readPlanUsage({ candidates: [cli.binPath] }) : null) },
      start: () => run({ ...cli, cliId: cli.spec.id, prompt: scopedWorkerPrompt(prompt, policy),
        allowed: "Read", cwd: root, t0: Date.now(), fieldCount: 0,
        log: message => { if (message.startsWith("⚠️")) console.warn(message); } }),
    });
    if (!result.ok || !current()) {
      return { verdict: "unavailable", notes: "The independent review was blocked or did not finish. Check manually." };
    }
    return parseReview(result.raw, { version, paragraphs });
  } catch (error) {
    console.error("[cv-review]", (error as NodeJS.ErrnoException).code);
    return { verdict: "unavailable", notes: "Unable to prepare or run the independent review." };
  }
}

// A Studio edit or regenerated PDF must not inherit another version's verdict.
export function reviewPath(report: string, pdf: string) {
  if (!/^\d+$/.test(report)) throw new Error("Invalid report number");
  const digest = createHash("sha256").update(fs.readFileSync(pdf)).digest("hex");
  return path.join(careerOpsRoot(), "data", "cv-reviews", `${Number(report)}-${digest}.json`);
}

export async function currentReview(report: number): Promise<CvReview | null> {
  try {
    const indexed = await pdfPathStatusForReport(String(report));
    if (indexed.status !== "found") return null;
    const saved = optionalText(reviewPath(String(report), indexed.path));
    if (!saved) return null;
    const result = JSON.parse(saved);
    if (result?.verdict === "unavailable" && typeof result.notes === "string") return result;
    return parseReview(saved);
  } catch (error) {
    console.error("[cv-review] read failed", (error as NodeJS.ErrnoException).code);
    return { verdict: "unavailable", notes: "Could not read the saved review." };
  }
}

export async function reviewPdf(cli: Reviewer | null, input: string, report: string, pdf: string, html: string): Promise<CvReview> {
  try {
    const root = careerOpsRoot();
    if (!cli || !reviewEnabled(root) || !canReview(cli)) return { verdict: "unavailable", notes: "Independent review unavailable." };
    const file = reviewPath(report, pdf);
    const reference = await loadStudioReference(input);
    const jd = "jd" in reference && reference.jd.kind === "text" ? reference.jd.text : "";
    if (!jd.trim()) return { verdict: "unavailable", notes: "JD unavailable. Check alignment manually." };
    const { reviewDirectory, reviewSources, renderForReview } =
      await import(/* webpackIgnore: true */ pathToFileURL(rootScript("lib/automation/review-render")).href);
    const directory = reviewDirectory(root);
    const sources = reviewSources(root);
    const current = () => file === reviewPath(report, pdf) && JSON.stringify(sources) === JSON.stringify(reviewSources(root));
    const { printed } = await renderForReview({ directory, sources, html, pdf });
    const content = printed.join("\n");
    if (!current()) return { verdict: "unavailable", notes: "Review inputs changed." };
    const review = await reviewCv(cli, content, jd, runPlanner, { current, pdf: path.basename(file) });
    if (!current()) return { verdict: "unavailable", notes: "Review inputs changed." };
    atomicWrite(path.join(directory, "review.json"), JSON.stringify(review));
    atomicWrite(file, JSON.stringify(review));
    return review;
  } catch (error) {
    console.error("[cv-review] PDF review unavailable", (error as NodeJS.ErrnoException).code);
    return { verdict: "unavailable", notes: "PDF generated, but review could not be completed or saved." };
  }
}
