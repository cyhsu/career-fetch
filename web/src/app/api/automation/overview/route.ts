import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { careerOpsRoot, readApplications, readLinkedReport, rootScript } from "@/lib/career-fetch";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function automation() {
  const url = pathToFileURL(rootScript("lib/automation/overview")).href;
  return import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url);
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req: Request) {
  try {
    const { readOverview, resolveOverviewReport } = await automation();
    const dataRoot = careerOpsRoot();
    const params = new URL(req.url).searchParams;
    if (!params.has("job_id") && !params.has("version")) return json(readOverview({ dataRoot }));
    const binding = resolveOverviewReport({ dataRoot, job_id: params.get("job_id"), version: params.get("version") });
    if (!binding) return json({ error: "review-again" }, 409);
    // The pipeline takes the first numeric row match. Refuse duplicate ids or
    // a different web-resolved link rather than relying on its number fallback.
    const rows = readApplications().filter(row => parseInt(row.n, 10) === binding.tracker_num);
    const report = rows.length === 1 ? readLinkedReport(rows[0]) : null;
    if (!report || createHash("sha256").update(report).digest("hex") !== binding.sha256) {
      return json({ error: "review-again" }, 409);
    }
    return new Response(null, {
      status: 307, headers: { Location: `/pipeline/${binding.tracker_num}`, "Cache-Control": "no-store" },
    });
  } catch {
    return json({ error: "overview-unavailable" }, 500);
  }
}

export async function POST(req: Request) {
  if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return json({ error: "invalid-action" }, 415);
  }
  const command = await readJsonObject(req, { maxBytes: 4096 });
  if (!command) return json({ error: "invalid-action" }, 400);
  try {
    const { overviewAction, OverviewError } = await automation();
    // The fixed offline scenario doesn't need the user's root at all.
    const options = command.action === "rehearse" ? {} : { dataRoot: careerOpsRoot() };
    try {
      return json(await overviewAction(options, command));
    } catch (error) {
      if (error instanceof OverviewError && error instanceof Error && "status" in error) {
        return json({ error: error.message }, Number(error.status));
      }
      throw error;
    }
  } catch {
    return json({ error: "action-unconfirmed" }, 500);
  }
}
