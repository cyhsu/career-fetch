import { pathToFileURL } from "node:url";
import { careerOpsRoot, rootScript } from "@/lib/career-fetch";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function core() {
  const url = pathToFileURL(rootScript("lib/automation/evidence")).href;
  return import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url);
}

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function GET() {
  try {
    const { listPendingEvidence } = await core();
    return reply(await listPendingEvidence({ dataRoot: careerOpsRoot() }));
  } catch {
    return reply({ error: "unavailable" }, 503);
  }
}

export async function POST(req: Request) {
  const body = await readJsonObject(req, { maxBytes: 64_000 });
  if (!body || body.confirmed !== true) return reply({ error: "invalid_decision" }, 400);
  const { confirmed: _, ...decision } = body;
  try {
    const { resolveEvidence } = await core();
    return reply(await resolveEvidence({ dataRoot: careerOpsRoot(), decision }));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "invalid_decision") return reply({ error: code }, 400);
    if (code === "stale_evidence" || code === "check_failed") return reply({ error: code }, 409);
    return reply({ error: "unavailable" }, 503);
  }
}
