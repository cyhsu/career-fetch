import { pathToFileURL } from "node:url";
import { careerOpsRoot, rootScript } from "@/lib/career-fetch";
import { resolveCli } from "@/lib/clis";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 960;

const reply = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return reply({ error: "invalid-action" }, 415);
  }
  const command = await readJsonObject(req, { maxBytes: 4096 });
  if (!command) return reply({ error: "invalid-action" }, 400);
  try {
    const url = pathToFileURL(rootScript("web/scripts/automation-continue")).href;
    const { continueManual, OverviewError } = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url);
    try {
      const result = await continueManual({
        dataRoot: careerOpsRoot(), resolveClaude: () => resolveCli("claude")?.binPath,
      }, command);
      return reply(result);
    } catch (error) {
      if (error instanceof OverviewError && error instanceof Error && "status" in error) {
        return reply({ error: error.message }, Number(error.status));
      }
      throw error;
    }
  } catch {
    return reply({ error: "action-unconfirmed" }, 503);
  }
}
