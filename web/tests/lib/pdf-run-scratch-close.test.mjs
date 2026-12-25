// A failed ATS scratch delete must not prevent completion or hold the PDF path.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { register } from "node:module";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";

const builder = new URL("../../src/lib/cv-from-json.mjs", import.meta.url).href;
const stub = `
export { withSharedPdfPath } from ${JSON.stringify(builder)};
export async function materializeTailoredCv({ dataRoot }) {
  return { ok: true, html: "<html>fixture</html>", warnings: [], scratchDir: dataRoot + "/locked" };
}`;
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, next) {
    if (specifier === "./cv-from-json.mjs" && context.parentURL?.endsWith("/automation-execution.mjs")) {
      return { url: "data:text/javascript," + encodeURIComponent(${JSON.stringify(stub)}), shortCircuit: true };
    }
    return next(specifier, context);
  }
`)}`, import.meta.url);
const { startWebRun, startAutomationJob } = await import("../../src/lib/automation-execution.mjs");

function child(output) {
  const proc = new EventEmitter();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  setImmediate(() => {
    proc.stdout.end(output);
    proc.stderr.end();
    proc.emit("close", 0);
  });
  return proc;
}

test("Web and scheduled runs complete despite scratch EPERM; a zero-exit render without a PDF still fails", { timeout: 5000 }, async (t) => {
  const root = fs.mkdtempSync(path.resolve(".execution-cv-"));
  const codeRoot = fileURLToPath(new URL("../../../", import.meta.url));
  for (const key of ["CAREER_OPS_PROFILE", "CAREER_OPS_ROOT", "CAREER_OPS_TRACKER"]) {
    const prior = process.env[key];
    delete process.env[key];
    t.after(() => {
      if (prior !== undefined) process.env[key] = prior;
      else delete process.env[key];
    });
  }
  process.env.CAREER_OPS_ROOT = root;
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  for (const dir of ["output", "reports", "config", "modes"]) fs.mkdirSync(path.join(root, dir));
  fs.writeFileSync(path.join(root, "resume.md"), "# Fixture");
  fs.writeFileSync(path.join(root, "config/profile.yml"), "language:\n  output: zh-TW");
  fs.writeFileSync(path.join(root, "modes/_profile.md"), "Fixture role");
  fs.writeFileSync(path.join(root, "modes/_custom.md"), "Use short sentences.");
  const report = path.join(root, "reports/001-fictional-2026-11-02.md");
  fs.writeFileSync(report, "# Test");
  const run = { kind: "pdf", input: "1", root, codeRoot, binPath: "fixture", spec: { id: "claude" }, today: "2026-11-02" };
  let cleanups = 0, renders = 0, marks = 0;
  const remove = fs.rmSync;
  t.mock.method(fs, "rmSync", (dir, options) => {
    if (dir !== root + "/locked") return remove(dir, options);
    cleanups++;
    throw Object.assign(new Error("locked"), { code: "EPERM" });
  });
  const services = {
    findReportFile: () => report,
    spawnCli(bin, args, options, fencing) {
      assert.equal(fencing.capabilities.network, false);
      assert.equal(fencing.capabilities.writes, false);
      assert.match(args[1], /Fixture role[\s\S]*Use short sentences[\s\S]*Write all human-facing output in "zh-TW"/);
      return child("<<cv-json>>\n{}\n<</cv-json>>");
    },
    spawnFn(bin, [script, html, pdf]) {
      if (path.basename(script) === "generate-pdf.mjs") {
        renders++;
        if (renders <= 2) fs.writeFileSync(pdf, "%PDF-1.4\n" + "X".repeat(renders));
        return child("");
      }
      assert.equal(path.basename(script), "mark-pdf-ready.mjs");
      marks++;
      return child('{"ok":true}');
    },
  };
  const web = await startWebRun(run, services, new AbortController().signal, () => {});
  assert.equal((await web.done).type, "done");
  const scheduled = await startAutomationJob(run, services);
  assert.equal((await scheduled.done).status, "completed");
  const missing = await startAutomationJob(run, services);
  assert.equal((await missing.done).status, "failed");
  assert.equal((await missing.done).result.type, "error");
  assert.deepEqual({ cleanups, renders, marks }, { cleanups: 3, renders: 3, marks: 2 });
});
