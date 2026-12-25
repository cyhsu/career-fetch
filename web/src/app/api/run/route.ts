import { spawn } from "node:child_process";
import fs from "node:fs";
import { RunInputError, startWebRun } from "@/lib/automation-execution.mjs";
import { matchingInboxRows, queueInboxEvaluation } from "@/lib/automation-web.mjs";
import { careerOpsRoot, findReportFile, readInbox, readScanDates } from "@/lib/career-fetch";
import { cliSubstitutionNotice, cliUnavailableError, resolveCliOrFallback } from "@/lib/clis";
import { runCoreCli } from "@/lib/core-cli";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { dataFolderMissingMessage, unsafeDataRootMessage } from "@/lib/core/data-root.mjs";
import { acquireTrackerWrite, releaseTrackerWrite } from "@/lib/core/run-registry";
import { reviewEnabled, reviewPdf } from "@/lib/cv-review";
import { parseEvaluationOptions } from "@/lib/evaluation-options.mjs";
import { localISODate } from "@/lib/followups";
import { prefetchJd } from "@/lib/jd-prefetch.mjs";
import { readJsonObject } from "@/lib/json-body";
import { spawnHeadlessCli } from "@/lib/spawn-cli.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 960; // tailoring, rendering and an optional independent review

export async function POST(req: Request) {
  const body = await readJsonObject<{ kind?: string; input?: string; cliId?: string; brief?: unknown; evaluationSections?: unknown; ats?: unknown; queue?: unknown }>(req);
  if (!body) return new Response(JSON.stringify({ error: "bad json" }), { status: 400 });
  const { kind = "evaluate", input, cliId: requestedCliId, brief } = body;
  const evaluation = kind === "evaluate" ? parseEvaluationOptions(body.evaluationSections) : undefined;
  if (evaluation && !evaluation.ok) return Response.json({ error: evaluation.error }, { status: 400 });
  if (typeof input !== "string" || !input.trim() || typeof requestedCliId !== "string" || !requestedCliId) {
    return new Response(JSON.stringify({ error: "input and cliId required" }), { status: 400 });
  }
  let root: string;
  try {
    root = careerOpsRoot();
  } catch (err) {
    const unsafe = unsafeDataRootMessage(err);
    if (!unsafe) throw err;
    return Response.json({ error: unsafe }, { status: 400 });
  }
  if (!fs.existsSync(root)) return Response.json({ error: dataFolderMissingMessage(root) }, { status: 400 });
  const resolved = resolveCliOrFallback(requestedCliId);
  if (!resolved) return Response.json(cliUnavailableError(requestedCliId), { status: 404 });
  const { spec, binPath } = resolved;
  const today = localISODate();
  const codeRoot = resolveCodeRoot(process.cwd(), process.env);
  // Scanner data, never model-inferred. Never forward a client-supplied reservation or JD override.
  const rows = kind === "evaluate" ? await matchingInboxRows(codeRoot, readInbox(), input) : [];
  // Quick Evaluate has no queue marker. Decide from the posting before the CLI:
  // neither an alternate spelling nor a CLI substitution may skip admission.
  if (body.queue !== undefined || rows.length) {
    if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return Response.json({ error: "JSON required" }, { status: 415 });
    }
    if (kind !== "evaluate" || (body.queue !== undefined && body.queue !== "inbox")
        || Object.keys(body).some(key => !["kind", "input", "cliId", "evaluationSections", "queue"].includes(key))) {
      return Response.json({ error: "Invalid background evaluation request" }, { status: 400 });
    }
    if (requestedCliId !== "claude" || spec.id !== "claude") {
      return Response.json({ error: "Inbox evaluation requires Claude Code. Select it in Config before retrying." }, { status: 409 });
    }
    return queueInboxEvaluation({ codeRoot, root, binPath, rows, evaluationSections: evaluation?.sections });
  }

  // Legacy manual URLs without inbox metadata, pasted JDs and other workers
  // still use the request-owned transport.
  const postedAt = kind === "evaluate" ? readScanDates().get(input) : undefined;
  const transport = new AbortController();
  const signal = AbortSignal.any([req.signal, transport.signal]);
  const enc = new TextEncoder();
  let sink: ReadableStreamDefaultController<Uint8Array> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const disconnect = () => {
    if (heartbeat) clearInterval(heartbeat);
    sink = undefined;
    transport.abort();
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { sink = controller; },
    cancel: disconnect,
  });
  const send = (event: unknown) => {
    if (!sink || signal.aborted) return;
    try { sink.enqueue(enc.encode(JSON.stringify(event) + "\n")); }
    catch { disconnect(); }
  };
  const writeToken = kind === "evaluate" || kind === "pdf" ? acquireTrackerWrite() : null;
  const close = () => {
    if (writeToken !== null) releaseTrackerWrite(writeToken);
    if (heartbeat) clearInterval(heartbeat);
    try { sink?.close(); } catch { /* already disconnected */ }
    sink = undefined;
  };
  try {
    const { done } = await startWebRun({
      root, codeRoot, spec, binPath, substitution: cliSubstitutionNotice(resolved),
      kind, input, today, postedAt, brief, evaluationSections: evaluation?.sections, ats: body.ats === true,
    }, {
      spawnFn: spawn, spawnCli: spawnHeadlessCli, prefetch: prefetchJd, runCoreCli,
      findReportFile, reviewEnabled, reviewPdf,
    }, signal, send);
    // The agent can be silent for minutes while it builds a filtered envelope.
    heartbeat = setInterval(() => send({ type: "keepalive" }), 10_000);
    void done.then(send, () => send({ type: "error", msg: "Run failed unexpectedly." })).finally(close);
  } catch (error) {
    close();
    if (signal.aborted) return new Response(null, { status: 499 });
    return Response.json({ error: error instanceof Error ? error.message : "failed to start the CLI" },
      { status: error instanceof RunInputError ? error.status : 500 });
  }
  return new Response(stream, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
