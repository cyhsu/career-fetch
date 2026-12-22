import { pathToFileURL } from "node:url";
import { careerOpsRoot, readInbox, rootScript } from "@/lib/career-fetch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const url = pathToFileURL(rootScript("lib/tracking")).href;
    const { briefing } = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url);
    const data = briefing(careerOpsRoot());
    return Response.json({ ...data, inbox: readInbox().filter(job => !job.done).length }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return Response.json({ error: "briefing-unavailable" }, { status: 500 });
  }
}
