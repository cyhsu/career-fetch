import { pathToFileURL } from "node:url";
import { careerOpsRoot, rootScript } from "@/lib/career-fetch";
import { readJsonObject } from "@/lib/json-body";

// The opt-in anonymous install count (lib/usage-ping.mjs). GET says whether to
// ask, and sends the count when the user already said yes and it is still
// unsent. POST records the answer; a yes sends the count right away. Nothing
// goes out before the user answers yes.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type UsagePing = {
  shouldAsk: (root: string) => boolean;
  readConsent: (root: string) => { answer: "yes" | "no"; sentAt?: string } | null;
  recordConsent: (root: string, answer: "yes" | "no") => unknown;
  sendIfConsented: (root: string) => Promise<string>;
};

async function core(): Promise<UsagePing> {
  return import(/* webpackIgnore: true */ pathToFileURL(rootScript("lib/usage-ping")).href);
}

export async function GET() {
  try {
    const m = await core();
    const root = careerOpsRoot();
    const ask = m.shouldAsk(root);
    const sent = ask ? "not-consented" : await m.sendIfConsented(root);
    return Response.json({ ask, answer: m.readConsent(root)?.answer ?? null, sent });
  } catch {
    // An older core without the module: never ask, never send.
    return Response.json({ ask: false, answer: null, sent: "unavailable" });
  }
}

export async function POST(req: Request) {
  const body = await readJsonObject<{ answer?: unknown }>(req, { maxBytes: 256 });
  const answer = body?.answer;
  if (answer !== "yes" && answer !== "no") return Response.json({ error: 'answer must be "yes" or "no"' }, { status: 400 });
  try {
    const m = await core();
    const root = careerOpsRoot();
    m.recordConsent(root, answer);
    const sent = await m.sendIfConsented(root);
    return Response.json({ answer, sent });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "could not save the answer" }, { status: 500 });
  }
}
