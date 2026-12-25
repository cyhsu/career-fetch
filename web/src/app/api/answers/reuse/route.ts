import { pathToFileURL } from "node:url";
import { careerOpsRoot, rootScript } from "@/lib/career-fetch";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";

const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  const body = await readJsonObject(req, { maxBytes: 128_000 });
  if (!body) return json({ error: "Invalid request." }, 400);
  try {
    const url = pathToFileURL(rootScript("lib/automation/questions")).href;
    const core = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url);
    const dataRoot = careerOpsRoot();
    const { revision, selected, answer, confirmed, id, scope, expires_at } = body;
    switch (body.action) {
      case "pending":
        return json(core.questionOverview({ dataRoot }));
      case "answer":
        return json(await core.answerQuestions({ dataRoot, revision, selected, answer, scope, confirmed, expires_at }));
      case "revoke":
        return json(await core.revokeAnswer({ dataRoot, revision, id, confirmed }));
      case "lookup":
      case "save":
      case "forget":
        return json(await core.reusableAnswer({ dataRoot, request: body }));
      default:
        return json({ error: "Invalid request." }, 400);
    }
  } catch (error) {
    const status = (error as { questionStatus?: number }).questionStatus;
    if ((status === 400 || status === 409) && error instanceof Error) return json({ error: error.message }, status);
    return json({ error: "Cannot access saved answers." }, 500);
  }
}
