import { careerOpsRoot } from "@/lib/career-fetch";
import { readJsonObject } from "@/lib/json-body";
import { trackingModule } from "@/lib/tracking-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET() {
  const session = process.env.CAREER_FETCH_TRACKING_SESSION;
  if (!session) return json({ available: false });
  try {
    const { webSettings } = await trackingModule();
    return json({ available: true, session, ...webSettings(careerOpsRoot()) });
  } catch {
    return json({ error: "read-failed" }, 500);
  }
}

export async function POST(req: Request) {
  const session = process.env.CAREER_FETCH_TRACKING_SESSION;
  if (!session || !req.headers.get("content-type")?.startsWith("application/json")) return json({ error: "local-only" }, 403);
  const body = await readJsonObject(req, { maxBytes: 1500 });
  if (!body || body.confirm !== true || body.session !== session || typeof body.revision !== "string"
      || typeof body.action !== "string" || !["configure", "sync", "disconnect"].includes(body.action)) {
    return json({ error: "confirmation-required" }, 400);
  }
  if (body.action === "configure" && (typeof body.account !== "string" || typeof body.provider !== "string"
      || !(body.daily === null || typeof body.daily === "string"))) return json({ error: "invalid-settings" }, 400);
  try {
    const { webTracking } = await trackingModule();
    return json({ available: true, session, ...await webTracking(careerOpsRoot(), body) });
  } catch (error) {
    if (error instanceof Error && error.message === "stale-settings") return json({ error: "stale-settings" }, 409);
    return json({ error: body.action === "sync" ? "sync-failed" : "settings-failed" }, 422);
  }
}
