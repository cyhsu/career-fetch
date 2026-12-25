import fs from "node:fs";
import { atomicWrite } from "@/lib/core/safe-write";
import { CHANNELS, isRealISODate, localISODate } from "@/lib/followups";
import { parseFollowupId } from "@/lib/followup-id.mjs";
import { followupsLogPath, withFollowupsWrite, followupsWriteError } from "@/lib/followups-server";
import { readJsonObject } from "@/lib/json-body";
import { appendFollowup, cell } from "@/lib/sent-review.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const body = await readJsonObject<{
    appNum?: string | number;
    num?: string | number; // legacy alias for appNum (old home-card payload)
    company?: string;
    role?: string;
    date?: string;
    channel?: string;
    contact?: string;
    notes?: string;
    note?: string; // legacy alias for notes
  }>(req);
  if (!body) return Response.json({ error: "bad json" }, { status: 400 });

  const appNum = parseFollowupId(body.appNum ?? body.num);
  if (appNum === null) {
    return Response.json({ error: "appNum (application #) required" }, { status: 400 });
  }
  const company = cell(body.company, 80);
  if (!company) return Response.json({ error: "company required" }, { status: 400 });

  // Default to the LOCAL day (local-first app — server clock is the user's
  // clock); validate as a REAL calendar date, not just the shape: one
  // impossible date (2026-13-45) in the log would crash the cadence engine.
  // FIX #7782: type-check before .trim(): a non-string (number, boolean, object,
  // array) would otherwise throw a TypeError and surface as a 500.
  if (body.date != null && typeof body.date !== "string") {
    return Response.json({ error: "date must be a string" }, { status: 400 });
  }
  const date = (body.date ?? localISODate()).trim();
  if (!isRealISODate(date)) {
    return Response.json({ error: "date must be a real calendar date (YYYY-MM-DD)" }, { status: 400 });
  }
  // FIX #7782: same guard for channel.
  if (body.channel != null && typeof body.channel !== "string") {
    return Response.json({ error: "channel must be a string" }, { status: 400 });
  }
  const rawChannel = (body.channel ?? "Other").trim();
  const channel = CHANNELS.find((c) => c.toLowerCase() === rawChannel.toLowerCase());
  if (!channel) {
    return Response.json({ error: `channel must be one of: ${CHANNELS.join(", ")}` }, { status: 400 });
  }
  const file = followupsLogPath();
  try {
    return await withFollowupsWrite(file, () => {
      const num = appendFollowup(file, {
        appNum, date, company, channel, role: body.role, contact: body.contact, notes: body.notes ?? body.note,
      });
      return Response.json({ ok: true, num, appNum, date, channel });
    });
  } catch (e) {
    return followupsWriteError(e, "write failed");
  }
}

// Remove ONE logged follow-up by its `num` (mistake correction — user-initiated
// from the history panel). Only the matching table row is dropped; every other
// byte of the file (header, other rows, legacy bullets) is preserved. Legacy
// bullets carry no num and cannot be deleted here.
export async function DELETE(req: Request) {
  const body = await readJsonObject<{ num?: string | number }>(req);
  if (!body) return Response.json({ error: "bad json" }, { status: 400 });
  const num = parseFollowupId(body.num);
  if (num === null) return Response.json({ error: "num required" }, { status: 400 });

  const file = followupsLogPath();
  if (!fs.existsSync(file)) return Response.json({ error: "no follow-up log" }, { status: 404 });
  try {
    return await withFollowupsWrite(file, () => {
      const lines = fs.readFileSync(file, "utf8").split("\n");
      const idx = lines.findIndex((line) => {
        if (!line.startsWith("|")) return false;
        const first = line.split("|")[1]?.trim() ?? "";
        return Number.parseInt(first, 10) === num && /^\d+$/.test(first);
      });
      if (idx === -1) return Response.json({ error: `follow-up #${num} not found` }, { status: 404 });
      const [removed] = lines.splice(idx, 1);
      // Deleting the log entry corrects cadence, not the source's consumed
      // state. Keep only the opaque receipt, outside the Markdown table.
      const receipt = removed.split("|")[8]?.match(/\[sent:[a-f0-9]{64}\]/)?.[0];
      if (receipt) lines.unshift(`<!-- ${receipt} -->`);
      atomicWrite(file, lines.join("\n"));
      return Response.json({ ok: true, num });
    });
  } catch (e) {
    return followupsWriteError(e, "delete failed");
  }
}