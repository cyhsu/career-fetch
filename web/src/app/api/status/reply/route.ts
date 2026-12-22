import { pathToFileURL } from "node:url";
import { careerOpsRoot, rootScript } from "@/lib/career-fetch";
import { runSetStatus } from "@/lib/core-cli";
import { readJsonObject } from "@/lib/json-body";
import { parseCliJson } from "@/lib/status-cli.mjs";

export const runtime = "nodejs";

type Review = { preview: { id: string }; writerArgs(num: number): string[] | null };

async function current(): Promise<{ reviews: Review[]; conflicts: number }> {
  const url = pathToFileURL(rootScript("lib/tracking")).href;
  const { trackingReviews } = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url);
  return trackingReviews(careerOpsRoot());
}

export async function GET() {
  try {
    const { reviews, conflicts } = await current();
    return Response.json({ items: reviews.map(r => r.preview), conflicts }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "reply-read-failed" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const body = await readJsonObject(req, { maxBytes: 1024 });
  if (!body || body.confirm !== true || typeof body.id !== "string" || !/^[a-f0-9]{64}$/.test(body.id)
      || typeof body.num !== "number" || !Number.isSafeInteger(body.num) || body.num < 1 || Object.keys(body).length !== 3) {
    return Response.json({ error: "confirmation-required" }, { status: 400 });
  }
  try {
    const { reviews } = await current();
    const args = reviews.find(r => r.preview.id === body.id)?.writerArgs(body.num);
    if (!args) return Response.json({ error: "review-again" }, { status: 409 });
    const result = await runSetStatus(args);
    if (result.timedOut) return Response.json({ error: "check-tracker" }, { status: 504 });
    if (result.code !== 0 || !parseCliJson(result.stdout)) {
      const status = result.code === 4 ? 503 : [2, 3].includes(result.code) ? 409 : 500;
      return Response.json({ error: "review-again" }, { status });
    }
    return Response.json({ ok: true });
  } catch {
    return Response.json({ error: "check-tracker" }, { status: 500 });
  }
}
