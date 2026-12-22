/**
 * Trusted in-process continuation of runOffer. Never infer approval from an
 * existing PDF, a child exit or the tracker flag. Each publication needs a
 * live T02 fence and the exact bytes returned by the T05 renderer.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseReportFilename } from "../../check-jd-archive.mjs";
import { applyManifestRow } from "../../generate-pdf.mjs";
import { getCodeRoot, isPluginInstallCopy } from "../../path-resolver.mjs";
import { withPipelineLock } from "../../pipeline-lock.mjs";
import { writeFileAtomic } from "../../tracker-utils.mjs";
import { localToday } from "../../lib/local-today.mjs";
import { nextAction } from "../../lib/automation/admission.mjs";
import { checkBudget } from "../../lib/automation/budget.mjs";
import { claimWork } from "../../lib/automation/claims.mjs";
import { checkEvidence } from "../../lib/automation/evidence.mjs";
import { cvBundleDigest, inspectArtifacts, reportWithPdf } from "../../lib/automation/recovery.mjs";
import { documentFor, runCvReview } from "../../lib/automation/review.mjs";
import { renderForReview, reviewDirectory, reviewSources } from "../../lib/automation/review-render.mjs";
import {
  digest, inputVersion, postingFingerprint, readJob, reviewBudgetDenied, staleSteps, updateJob,
} from "../../lib/automation/state.mjs";
import { prepareAutomationCv } from "../src/lib/automation-execution.mjs";
import { reviewEnabled } from "../src/lib/cv-review-contract.mjs";
import { markTrackerReady } from "../src/lib/pdf-render.mjs";
import { dispatchWorker, findClaude, readOfferInputs, spec, stillOwns } from "./automation-worker.mjs";

const codeRoot = getCodeRoot();
const stop = reason => ({ ok: false, reason });
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
function requireCurrent(condition) {
  if (!condition) throw new Error("Unverified CV input or artifact");
}

// Only harness-selected relative names; refuse indirect reads and writes.
function fileAt(root, name, directory = false) {
  const parts = name.split("/");
  let file = root;
  for (const [i, part] of parts.entries()) {
    requireCurrent(part && ![".", ".."].includes(part) && !/[\\:\x00-\x1f]/.test(part));
    file = path.join(file, part);
    const info = stat(file);
    if (info) requireCurrent(directory || i + 1 < parts.length ? info.isDirectory() : info.isFile() && info.nlink === 1);
  }
  return file;
}

function pathsFor(dataRoot, state) {
  const reports = path.join(dataRoot, "reports");
  requireCurrent(stat(reports)?.isDirectory());
  const names = fs.readdirSync(reports).filter(name => parseReportFilename(name)?.reportNum === state.report_num);
  requireCurrent(names.length === 1 && /^\d+-[a-z0-9-]+-\d{4}-\d{2}-\d{2}\.md$/.test(names[0]));
  const report = fileAt(dataRoot, `reports/${names[0]}`);
  const original = fs.readFileSync(report);
  requireCurrent(digest(original) === state.verified.evaluate.sha256);
  return {
    report, markdown: original.toString("utf8"), index: fileAt(dataRoot, "data/pdf-index.tsv"),
    draft: fileAt(dataRoot, `data/automation/.cv-${state.job_id}.json`),
  };
}

function archive(dataRoot, state) {
  const { pdf } = state.expected;
  return { pdf: fileAt(dataRoot, pdf), html: fileAt(dataRoot, pdf.replace(/\.pdf$/, ".html")) };
}

function checkedPdf(rendered) {
  const bytes = fs.readFileSync(rendered.path);
  requireCurrent(bytes.subarray(0, 5).equals(Buffer.from("%PDF-")) && digest(bytes) === rendered.pdf_sha256);
  return bytes;
}

function verifyClaims(claims) {
  requireCurrent(Array.isArray(claims) && claims.length > 0 && claims.length <= 300
    && claims.every(c => ["resume.md", "article-digest.md"].includes(c?.source)));
}

function readDraft(dataRoot, state, paths) {
  const { pdf, html } = archive(dataRoot, state);
  const draft = JSON.parse(fs.readFileSync(paths.draft, "utf8"));
  verifyClaims(draft.claims);
  const source = documentFor(draft.claims.map(c => c.text));
  requireCurrent(["letter", "a4"].includes(draft.format) && draft.pdf_sha256 === state.verified.cv.pdf_sha256
    && digest(fs.readFileSync(pdf)) === draft.pdf_sha256 && fs.readFileSync(html, "utf8") === source);
  return { ...draft, html: source };
}

async function generate(ctx, prepared, controller) {
  const { dataRoot, handle, budget, services, paths, current } = ctx;
  const { state, reservedNum } = handle;
  const { pdf, html } = archive(dataRoot, state);
  const prior = state.expected.prior_cv;
  const header = reportWithPdf(paths.markdown, state.expected.pdf, prior);
  const checkSlot = () => {
    archive(dataRoot, state);
    if (prior) requireCurrent(cvBundleDigest(dataRoot, state) === prior);
    else requireCurrent(!stat(pdf) && !stat(html) && !stat(paths.draft));
    const index = stat(paths.index) ? fs.readFileSync(paths.index, "utf8") : "";
    const rows = index.split(/\r?\n/);
    const lines = applyManifestRow(rows, { reportNum: reservedNum, pdf: state.expected.pdf });
    requireCurrent(lines.length === Number(!prior) + rows.filter(line => line.trim() && !line.startsWith("#")).length);
    return index;
  };
  current();
  checkSlot();
  const { stopped, value, usage } = await dispatchWorker({ dataRoot, handle, budget, prepared, controller, services });
  if (stopped) return stopped;
  const { claims, format } = await prepared.draft(value);
  verifyClaims(claims);
  const evidence = await checkEvidence({ dataRoot, consumer: "cv", claims });
  if (!evidence.ok) {
    await handle.fail("worker_failed", usage);
    return stop("unsupported_claim");
  }
  const paragraphs = evidence.allowed.map(c => c.text);
  const source = documentFor(paragraphs);
  current();
  let rendered;
  try {
    rendered = await services.render({ directory: reviewDirectory(dataRoot), html: source,
      paragraphs, sources: reviewSources(dataRoot), signal: controller.signal, format });
  } catch {
    await handle.fail("worker_failed", usage);
    return stop("mechanical_check_failed");
  }
  const observations = {};
  const saved = await withPipelineLock(paths.report, () => withPipelineLock(paths.index, () =>
    handle.commit(async () => {
      current();
      const index = checkSlot();
      fs.mkdirSync(path.dirname(pdf), { recursive: true });
      archive(dataRoot, state);
      const [row] = applyManifestRow([], { reportNum: reservedNum, pdf: state.expected.pdf,
        html: state.expected.pdf.replace(/\.pdf$/, ".html"), format, date: localToday(), kind: "cv" });
      let manifest = index || "# report\tpdf\thtml\tformat\tdate\tkind\n";
      if (prior) {
        manifest = index.replace(/^[^#\r\n][^\r\n]*/gm, line => line.split("\t")[1] === state.expected.pdf ? row : line);
      } else {
        if (!manifest.endsWith("\n")) manifest += "\n";
        manifest += `${row}\n`;
      }
      const { pdf_sha256 } = rendered;
      const publish = (file, bytes) => prior ? writeFileAtomic(file, bytes, { mode: 0o600 })
        : fs.writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });
      publish(pdf, checkedPdf(rendered));
      publish(html, source);
      publish(paths.draft, JSON.stringify({ format, pdf_sha256,
        claims: evidence.allowed.map(({ source, line, text }) => ({ source, line, text })) }));
      writeFileAtomic(paths.index, manifest, { mode: 0o600 });
      const bundle_sha256 = cvBundleDigest(dataRoot, state);
      const mark = await markTrackerReady({ spawnFn: spawn, execPath: process.execPath,
        coreRoot: codeRoot, reportNum: reservedNum, dataRoot });
      requireCurrent(mark.ok && mark.data?.num === state.verified.track.tracker_num);
      current();
      requireCurrent(digest(fs.readFileSync(pdf)) === pdf_sha256 && fs.readFileSync(html, "utf8") === source);
      if (!prior) writeFileAtomic(paths.report, header.markdown, { mode: 0o600 });
      observations.cv = { pdf_sha256, bundle_sha256, report_num: state.report_num, render_passed: true,
        version: inputVersion("cv", state.inputs), original_pdf_line: header.original };
    }, { observations, usage })));
  return saved.next === "review_cv" ? { ok: true, state: saved } : stop(saved.error ?? "needs_check");
}

async function review(ctx) {
  const { dataRoot, handle, paths, services, cli, jd, budget, current } = ctx;
  const { state } = handle;
  const draft = readDraft(dataRoot, state, paths);
  let finalHtml;
  const result = await runCvReview({ dataRoot, job_id: state.job_id, jd, handle, cli, budget,
    html: draft.html, claims: draft.claims }, {
    run: services.run,
    render(options) {
      finalHtml = options.html;
      return services.render({ ...options, format: draft.format });
    },
  });
  if (!result.approved) {
    if (stillOwns(dataRoot, state)) await handle.fail("worker_failed");
    if (reviewBudgetDenied(result.reason)) {
      const after = readJob({ dataRoot, job_id: state.job_id });
      if (after?.revision === state.revision + 1 && after.error === "worker_failed") {
        await updateJob({ dataRoot, job_id: state.job_id, revision: after.revision, attempt_id: state.attempt_id,
          action: "needs_input", error: "review_budget_denied" });
      }
    }
    return stop(result.reason);
  }
  // A skipped or failed publish also runs recovery. Pass no proof until the
  // exact reviewed bytes are in place and all commit-time checks have passed.
  const observations = {};
  const saved = await withPipelineLock(paths.report, () => withPipelineLock(paths.index, () =>
    handle.commit(() => {
      current();
      requireCurrent(reviewEnabled(dataRoot) && readDraft(dataRoot, state, paths).html === draft.html);
      const { pdf, html } = archive(dataRoot, state);
      const bytes = checkedPdf(result);
      if (result.requiresPublish) {
        writeFileAtomic(html, finalHtml, { mode: 0o600 });
        writeFileAtomic(pdf, bytes, { mode: 0o600 });
        result.observations.cv.bundle_sha256 = cvBundleDigest(dataRoot, state);
      }
      requireCurrent(digest(fs.readFileSync(pdf)) === result.pdf_sha256 && fs.readFileSync(html, "utf8") === finalHtml);
      Object.assign(observations, result.observations);
    }, { observations })));
  if (saved.next !== "read_form" || saved.verified.review?.pdf_sha256 !== result.pdf_sha256) {
    return stop(saved.error ?? "needs_check");
  }
  return { ok: true, state: saved };
}

/** A trusted manual caller must supply manualChoice:true for this job, never
 * a schedule ID. The scheduler supplies fresh subscription telemetry; services are trusted
 * in-process test seams, never fields copied from a posting or an HTTP body.
 * prepareApplication owns its own admission, claim and debit. No submission. */
export async function runCv({
  dataRoot, job_id, offer, source, schedule_id, round_id, billing, planUsage, readPlanUsage: queryUsage,
  isCurrent, assertReady, prepareApplication, manualChoice,
}, { binPath, spawnCli, run, render = renderForReview } = {}) {
  let handle;
  try {
    const manual = source === "manual" && manualChoice === true && schedule_id == null && round_id == null;
    if (!(manual ? ["subscription", "metered"].includes(billing) : source === "scheduled" && billing === "subscription")
        || typeof isCurrent !== "function" || typeof assertReady !== "function"
        || (billing === "subscription" && typeof queryUsage !== "function") || !path.isAbsolute(dataRoot)
        || isPluginInstallCopy(dataRoot)) return stop("not_authorized");
    dataRoot = fs.realpathSync(dataRoot);
    if (isPluginInstallCopy(dataRoot)) return stop("invalid_root");
    let state = readJob({ dataRoot, job_id });
    if (!state) return stop("not_ready");
    const jd = offer?.verbatimJd;
    if (!jd?.trim() || postingFingerprint(offer.url, digest(jd.trim())) !== state.fingerprint) {
      return stop("posting_mismatch");
    }
    const snapshot = () => ({ ...readOfferInputs({ dataRoot, verbatimJd: jd }),
      questions: state.inputs.questions, answers: state.inputs.answers });
    if (!isCurrent()) return stop("schedule_changed");
    assertReady();
    const inputs = snapshot();
    const [stale] = staleSteps(state.inputs, inputs);
    if (stale === "cv" && ["queued", "ready", "needs_input"].includes(state.status)) {
      state = await updateJob({ dataRoot, job_id, revision: state.revision, action: "invalidate", inputs });
    } else if (stale) return stop("inputs_changed");
    const refreshUsage = async () => {
      try { return billing === "subscription" ? await queryUsage() : undefined; }
      catch { return undefined; }
    };
    if (manual && billing === "subscription") planUsage = await refreshUsage();
    if (manual && state.step === "review" && state.status === "needs_input" && state.error) {
      if (!reviewEnabled(dataRoot)) return stop("review_disabled");
      const gate = checkBudget({ dataRoot, job_id, source, billing, planUsage, step: "review" });
      if (!gate.ok) return gate;
      state = await updateJob({ dataRoot, job_id, revision: state.revision, action: "resume", manualChoice });
    }
    const action = () => nextAction({ dataRoot, state, source });
    const first = action();
    const steps = { cv: ["cv", "review"], review: ["review"], form: [] }[first.action];
    if (!steps || (!steps.length && typeof prepareApplication !== "function")) return stop(first.reason ?? "not_ready");
    const hold = async (reason, error) => {
      await updateJob({ dataRoot, job_id, revision: state.revision, action: "needs_input", error });
      return stop(reason);
    };
    if (steps.length) binPath ??= findClaude();
    const cli = { spec, binPath };
    const paths = pathsFor(dataRoot, state);
    const sources = JSON.stringify(reviewSources(dataRoot));
    const services = { spawnCli, run, render, findReportFile: () => paths.report };
    const current = () => {
      requireCurrent(isCurrent() && !staleSteps(state.inputs, snapshot()).length
        && JSON.stringify(reviewSources(dataRoot)) === sources
        && pathsFor(dataRoot, state).markdown === paths.markdown);
    };
    const budget = { source, schedule_id, round_id, billing, planUsage, async readPlanUsage() {
      assertReady();
      const usage = await refreshUsage();
      current();
      return usage;
    } };
    for (const step of steps) {
      const next = action();
      if (next.action !== step) return stop(next.reason ?? "not_ready");
      if (step === "review" && !reviewEnabled(dataRoot)) return await hold("review_disabled", "review_disabled");
      const gate = checkBudget({ ...budget, dataRoot, job_id, step });
      if (step === "review" && !gate.ok && reviewBudgetDenied(gate.reason)) {
        return await hold(gate.reason, "review_budget_denied");
      }
      if (!gate.ok) return step === "review" && gate.reason === "step_not_allowed"
        ? stop("review_not_authorized") : gate;
      if (!binPath || !path.isAbsolute(binPath)) return step === "review"
        ? await hold("cli_unavailable", "review_unavailable") : stop("cli_unavailable");
      current();
      const controller = new AbortController();
      let prepared, pdf;
      if (step === "cv") {
        fileAt(dataRoot, ".career-ops-web/pdf-tmp", true);
        prepared = await prepareAutomationCv({ root: dataRoot, codeRoot, today: localToday(),
          input: String(state.report_num), ...cli }, services, controller.signal);
        pdf = state.expected.prior_cv ? state.expected.pdf
          : path.relative(dataRoot, prepared.paths.finalPdf).split(path.sep).join("/");
        requireCurrent(!state.expected.pdf || state.expected.pdf === pdf);
        fileAt(dataRoot, pdf);
        reportWithPdf(paths.markdown, pdf, state.expected.prior_cv);
      }
      current();
      handle = await claimWork({ dataRoot, inputs: state.inputs, fingerprint: state.fingerprint,
        executor: source, source, step, pdf });
      if (!handle.claimed) return stop(handle.reason);
      requireCurrent(handle.state.job_id === job_id && handle.state.revision === state.revision + 1
        && inspectArtifacts({ dataRoot, state: { ...handle.state, model_pending: null },
          inputs: snapshot() }).next === state.next);
      const ctx = { dataRoot, handle, budget, paths, services, current, cli, jd };
      const result = step === "cv" ? await generate(ctx, prepared, controller) : await review(ctx);
      if (!result.ok) return result;
      state = result.state;
      Object.assign(paths, pathsFor(dataRoot, state));
    }
    const next = action();
    if (next.action !== "form" && next.reason !== "cv_only") return stop(next.reason ?? "needs_check");
    if (next.action === "form" && prepareApplication) {
      const gate = checkBudget({ ...budget, dataRoot, job_id, step: "answer" });
      if (!gate.ok && first.action === "form") return gate;
      if (gate.ok) {
        const usage = await budget.readPlanUsage();
        const admission = checkBudget({ ...budget, dataRoot, job_id, step: "answer", planUsage: usage });
        if (!admission.ok && first.action === "form") return admission;
        if (admission.ok && action().action === "form") {
          const prepared = await prepareApplication({ dataRoot, job_id, offer, ...budget, planUsage: usage,
            state, isCurrent, assertReady });
          if (prepared?.ok === false) return stop(prepared.reason ?? "needs_check");
        } else if (first.action === "form") {
          return stop("not_ready");
        }
      }
    }
    return { ok: true, reason: "approved", job_id, reportN: state.report_num };
  } catch {
    try {
      if (handle?.claimed && stillOwns(dataRoot, handle.state)) await handle.fail("worker_failed");
      if (readJob({ dataRoot, job_id })?.status === "cancelled") return stop("cancelled");
    } catch { /* Uncertain outcome is not authorization to retry. */ }
    return stop("cv_failed");
  }
}
