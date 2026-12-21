import { readJsonObject } from "@/lib/json-body";
import { experienceCore } from "@/lib/master-experiences";

export const runtime = "nodejs";

// Preview only. File names are display labels, never paths to open.
export async function POST(req: Request) {
  const body = await readJsonObject(req, { maxBytes: 2_000_000 });
  if (!body || typeof body.resume !== "string" || !Array.isArray(body.files) ||
      body.files.length > 20 || body.files.some(file => !file || typeof file.name !== "string" ||
        typeof file.content !== "string" || file.content.length > 200_000)) {
    return Response.json({ error: "Invalid or oversized resume selection." }, { status: 400 });
  }
  try {
    const core = await experienceCore();
    return Response.json(core.experiencePreview(body.resume, body.files));
  } catch (error) {
    console.error("[experiences] preview failed", error);
    return Response.json({ error: "Could not parse experiences." }, { status: 500 });
  }
}
