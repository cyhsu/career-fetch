import { pathToFileURL } from "node:url";
import { careerOpsRoot, rootScript } from "@/lib/career-fetch";
import { runCoreCli } from "@/lib/core-cli";
import { readTrackerFile, resolveTrackerPath } from "@/lib/core/tracker-files.mjs";
import { localISODate } from "@/lib/followups";
import { FollowupsBusyError, followupsLogPath, followupsWriteError, withFollowupsWrite } from "@/lib/followups-server";
import { readJsonObject } from "@/lib/json-body";
import { appendFollowup, readFollowupLog, sentReviews } from "@/lib/sent-review.mjs";
import { parseCliJson } from "@/lib/status-cli.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function current(logPath: string) {
  const root = careerOpsRoot();
  const source = pathToFileURL(rootScript("lib/tracking")).href;
  const { readTracking } = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ source);
  if (!readTracking(root).events.some((event: { kind: string }) => event.kind === "sent")) return [];
  const trackerPath = resolveTrackerPath(root);
  const tracker = readTrackerFile(root);
  if (!tracker) return [];

  // Run the same fresh cadence as /api/followups: active rows, retirements,
  // profile switches, applied dates (including the ledger) and redirected logs.
  const matcherUrl = pathToFileURL(rootScript("reply-matcher")).href;
  const [matcher, result] = await Promise.all([
    import(/* webpackIgnore: true */ /* turbopackIgnore: true */ matcherUrl),
    runCoreCli("followup-cadence", ["--json"], { maxBuffer: 16 * 1024 * 1024 }),
  ]);
  const cadence = result.code === 0 && parseCliJson(result.stdout);
  if (!cadence || !Array.isArray(cadence.entries)) throw new Error("cadence unavailable");
  if (!cadence.entries.length || cadence.followupsEnabled === false) return [];
  // A sync or disconnect can replace the cache while the child is running.
  const { events } = readTracking(root);
  if (trackerPath !== resolveTrackerPath(root) || tracker !== readTrackerFile(root)) return [];
  const log = readFollowupLog(logPath) ?? "";
  return sentReviews({ events, tracker, trackerPath, logPath, log, entries: cadence.entries, matcher, localISODate });
}

export async function GET() {
  try {
    const reviews = await current(followupsLogPath());
    return Response.json({ items: reviews.map(review => review.preview) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "sent-read-failed" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const body = await readJsonObject(req, { maxBytes: 1024 });
  if (!body || body.confirm !== true || typeof body.id !== "string" || !/^[a-f0-9]{64}$/.test(body.id)
      || typeof body.num !== "number" || !Number.isSafeInteger(body.num) || body.num < 1 || Object.keys(body).length !== 3) {
    return Response.json({ error: "confirmation-required" }, { status: 400 });
  }
  try {
    const file = followupsLogPath();
    return await withFollowupsWrite(file, async () => {
      const reviews = await current(file);
      const row = reviews.find(review => review.preview.id === body.id)?.rowFor(body.num);
      if (!row) return Response.json({ error: "review-again" }, { status: 409 });
      appendFollowup(file, row);
      return Response.json({ ok: true });
    });
  } catch (error) {
    if (error instanceof FollowupsBusyError) return followupsWriteError(error);
    return Response.json({ error: "sent-write-failed" }, { status: 500 });
  }
}
