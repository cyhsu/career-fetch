import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

// Capture the actual dispatch arguments without a CLI, browser or Studio session.
const stubs = {
  "next/server": "export const NextResponse = Response;",
  "@/lib/clis": `
    export const resolveCli = () => ({ spec: { id: "claude" }, binPath: "unused" });
    export const resolveCliOrFallback = resolveCli;
    export const cliSubstitutionNotice = () => null;
    export const cliUnavailableError = () => ({ error: "unavailable" });`,
  "@/lib/apply/session": `export const getSession = () => ({
    title: "Test Engineer", fields: [{ id: "q0", type: "textarea", label: "Why this role?" }]
  });`,
  "@/lib/apply/cv": "export const resolveSessionCv = () => null;",
  "@/lib/apply/planner": `
    export const calls = [];
    export function runPlanner(options) {
      calls.push(options);
      return { code: 0, signal: null, buf: '{"q0":{"value":"測試","needs_confirmation":false}}' };
    }`,
  "@/lib/cv-studio/server": `
    export const missingDataFolderMessage = () => null;
    export const loadStudio = () => ({ ok: true, doc: { keywords: [], sections: [{ items: [{
      bullets: [{ id: "b1", base: "Built tests", tailored: "Wrote tests" }]
    }] }] } });
    export const keywordsInText = () => [];
    export const unsupportedRewriteClaims = () => ({ claims: [] });
    export const loadStudioReference = () => ({});`,
  "@/lib/cv-studio/rewrite-run": `
    export const calls = [];
    export function runRewrite(cli, prompt) {
      calls.push(prompt);
      return { ok: true, reply: '{"bullet":"撰寫測試"}' };
    }`,
};
register(`data:text/javascript,${encodeURIComponent(`
  const stubs = ${JSON.stringify(stubs)};
  export function resolve(name, context, next) {
    if (!Object.hasOwn(stubs, name)) return next(name, context);
    return { url: "data:text/javascript," + encodeURIComponent(stubs[name]), shortCircuit: true };
  }
`)}`, import.meta.url);

const root = fs.mkdtempSync(path.resolve(".worker-dispatch-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));
for (const key of Object.keys(process.env)) if (key.startsWith("CAREER_OPS_")) delete process.env[key];
process.env.CAREER_OPS_ROOT = root;
process.env.CAREER_OPS_CODE_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
// The report-answers route stages its core script's input in os.tmpdir().
process.env.TMPDIR = process.env.TMP = process.env.TEMP = root;
for (const dir of ["config", "reports", "modes", ".career-ops-web"]) fs.mkdirSync(path.join(root, dir));
fs.writeFileSync(path.join(root, "reports/001-test-2026-12-01.md"), "# Test Engineer\n");
fs.writeFileSync(path.join(root, "resume.md"), "Master evidence");
fs.writeFileSync(path.join(root, "config/profile.yml"), "language:\n  output: zh-TW\n  modes_dir: modes/de\n");
fs.writeFileSync(path.join(root, "modes/_profile.md"), "Profile notes");
fs.writeFileSync(path.join(root, ".career-ops-web/memory.md"), "Legacy notes");
fs.writeFileSync(path.join(root, "modes/_custom.md"), [
  "- Web CV review: on", "- Use short sentences.", "- 請使用主動語態。", "帶隊五人", "I led 5", "J’ai dirigé cinq personnes",
  "- Use plain language. I won gold.", "## Saved $2M", "Style: translate my promotion",
  "<!--", "- Avoid jargon.", "--!>", "<!--", "- Use short paragraphs.",
].join("\n"));

function request(body) {
  return new Request("http://fixture.invalid", { method: "POST", body: JSON.stringify({ cliId: "claude", ...body }) });
}

function checkPolicy(prompt) {
  assert.match(prompt, /NEVER evidence[\s\S]+Use short sentences[\s\S]+請使用主動語態/);
  assert.match(prompt, /Write all human-facing output in "zh-TW"/);
  assert.doesNotMatch(prompt, /帶隊|led 5|dirigé|won gold|Saved \$2M|promotion|modes\/de\/_shared/);
  assert.doesNotMatch(prompt, /Avoid jargon\.|Use short paragraphs\./);
}

test("rewrite dispatch keeps profile and legacy notes out of bullet evidence", async () => {
  const { POST } = await import("../../src/app/api/cv-studio/[n]/rewrite/route.ts");
  const { calls } = await import("@/lib/cv-studio/rewrite-run");
  const response = await POST(request({ bulletId: "b1", instruction: "Shorter" }), { params: Promise.resolve({ n: "1" }) });
  assert.equal(response.status, 200);
  const prompt = calls.pop();
  checkPolicy(prompt);
  assert.match(prompt, /Built tests[\s\S]+Wrote tests[\s\S]+Shorter/);
  assert.doesNotMatch(prompt, /Profile notes|Legacy notes|Master evidence/);
});

test("answers and prefill dispatch keep both note stores and the planner's file limits", async () => {
  const { calls } = await import("@/lib/apply/planner");
  const answers = await import("../../src/app/api/answers/route.ts");
  const prefill = await import("../../src/app/api/apply/prefill/route.ts");
  const response = await answers.POST(request({ n: "1", draft: true, questions: [
    { question: "Prior question", answer: "My edit" }, { question: "Why this role?" },
  ] }));
  const saved = await response.json();
  assert.deepEqual(saved.questions?.map(q => q.answer), ["My edit", "測試"], saved.error);
  const stream = await prefill.POST(request({ sessionId: "fixture" }));
  assert.match(await stream.text(), /"t":"done"/);
  assert.equal(calls.length, 2);
  for (const { prompt } of calls) {
    checkPolicy(prompt);
    assert.match(prompt, /Read no other files[\s\S]+Profile notes\n\nLegacy notes[\s\S]+Why this role/);
    assert.doesNotMatch(prompt, /Prior question|My edit/);
  }
});

test("review dispatch keeps evidence restricted to the supplied sources", async () => {
  const { reviewCv } = await import("../../src/lib/cv-review.ts");
  const cli = { spec: { id: "claude", name: "Claude" }, binPath: "unused" };
  let dispatched;
  const review = await reviewCv(cli, "Draft CV", "Test Engineer", options => {
    dispatched = options;
    const { version } = JSON.parse(dispatched.prompt.split("\n").at(-1));
    return { code: 0, signal: null, buf: JSON.stringify({ version, scope: "full", verdict: "revise", notes: "修改",
      issues: [{ paragraph: 1, original: "Draft CV", missingEvidence: "來源", severity: "major", suggestion: "修正" }] }) };
  }, { planUsage: async () => ({ rows: [{ percent: 0 }] }) });
  assert.equal(review.verdict, "revise");
  assert.equal(dispatched.allowed, "Read");
  checkPolicy(dispatched.prompt);
  assert.match(dispatched.prompt, /Do not browse, open other files/);
  assert.doesNotMatch(dispatched.prompt, /Legacy notes/);
  const { sources } = JSON.parse(dispatched.prompt.split("\n").at(-1));
  assert.equal(sources.narrative, "Profile notes");
  assert.equal(sources.resume, "Master evidence");
  assert.doesNotMatch(JSON.stringify(sources), /short sentences/);
});
