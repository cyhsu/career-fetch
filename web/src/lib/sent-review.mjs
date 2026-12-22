import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function hash(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/**
 * Both the manual and sent-mail routes write the same canonical table.
 * @param {unknown} value
 * @param {number} [max]
 */
export function cell(value, max) {
  const text = String(value ?? "").replace(/[\r\n]+/g, " ").replace(/\|/g, "/").trim();
  return max ? text.slice(0, max) : text;
}

const TABLE_HEADER = "| num | appNum | date | company | role | channel | contact | notes |\n|---|---|---|---|---|---|---|---|\n";

export function readFollowupLog(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

/** Caller must hold withFollowupsWrite(file) across review and append. */
export function appendFollowup(file, { appNum, date, company, role, channel, contact, notes }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const existing = readFollowupLog(file);
  let num = 1;
  let hasHeader = false;
  for (const line of (existing ?? "").split("\n")) {
    if (!line.startsWith("|")) continue;
    const first = line.split("|")[1].trim();
    // CLI files may use "#"; legacy bullets carry no row number.
    if (/^(num|#)$/i.test(first)) hasHeader = true;
    const n = Number.parseInt(first, 10);
    if (Number.isInteger(n) && n >= num) num = n + 1;
  }
  let out = existing === null ? "# Follow-ups\n\n" : "";
  if (existing && !existing.endsWith("\n")) out += "\n";
  if (!hasHeader) out += TABLE_HEADER;
  const cells = [num, appNum, date, cell(company, 80), cell(role, 80), channel, cell(contact, 120), cell(notes)];
  fs.appendFileSync(file, `${out}| ${cells.join(" | ")} |\n`, "utf8");
  return num;
}

// Match against the whole tracker before filtering. A named but closed role
// must not silently transfer its mail to a different, still-open application.
export function sentReviews({ events, tracker, trackerPath, logPath, log, entries, matcher, localISODate }) {
  const apps = matcher.parseReplyApps(tracker);
  const counts = new Map();
  for (const { num } of apps) counts.set(num, (counts.get(num) ?? 0) + 1);
  const active = new Map(entries.map(entry => [entry.num, entry]));
  // Cadence resolves dedup redirects but preserves the original log row.
  const contacts = entries.flatMap(entry => entry.followups.map(f => ({ ...f, appNum: entry.num })));
  const snapshot = hash([trackerPath, tracker, logPath]);
  const reviews = [];
  const seen = new Map();
  for (const { kind, key, at, subject, address, text } of events) {
    if (kind !== "sent") continue;
    const event = { key, at, subject, address, text };
    if (!seen.has(key)) seen.set(key, event);
    else if (hash(seen.get(key)) !== hash(event)) seen.set(key, null);
  }
  for (const event of seen.values()) {
    if (!event) continue;
    const { key, at, subject, address, text } = event;
    const instant = new Date(at);
    if (!Number.isFinite(instant.getTime()) || instant.getTime() > Date.now() || !address.trim()) continue;
    const date = localISODate(instant);
    // Unlike the transient review id, this receipt survives tracker edits,
    // including a change of status or a different choice of job at one company.
    const receipt = `[sent:${hash(key)}]`;
    if (log.includes(receipt)) continue;
    const message = { message_id: key, from: address, subject, body_snippet: text, received_at: at };
    const [match] = matcher.matchCandidates([message], apps, contacts);
    const nums = match.candidate_nums ?? [match.application_num];
    let candidates = apps.filter(app => nums.includes(app.num));
    if (!candidates.length || candidates.some(app => counts.get(app.num) !== 1)) continue;
    if (match.confidence === "low") {
      // The employer's strongest domain can belong to a different role. Resolve
      // explicit titles and requisitions BEFORE dropping inactive peers; the
      // matcher loses individual signals when it reports an ambiguity.
      if (!candidates.some(app => matcher.matchCandidates([message], [app], contacts)[0].confidence !== "low")) continue;
      const context = `${subject} ${text}`;
      const exact = candidates.filter(app => matcher.checkRoleMatchExact(context, app.role));
      if (exact.length) candidates = exact;
      const ids = matcher.requisitions(context);
      if (ids.size > 1) continue;
      if (ids.size) candidates = candidates.filter(app => {
        const recorded = matcher.requisitions(app.notes);
        return recorded.size === 1 && ids.has([...recorded][0]);
      });
    }

    const eligible = candidates.map(app => active.get(app.num)).filter(entry =>
      entry && Number.isSafeInteger(entry.num) && entry.num > 0 && entry.appliedDate <= date
      && !entry.followups.some(f => f.date === date && f.channel.toLowerCase() === "email"));
    if (!eligible.length) continue;

    const choices = eligible.map(({ num, company, role }) => ({ num, company, role }));
    const suggestedNum = match.confidence === "high" && choices.length === 1 ? match.application_num : null;
    const id = hash([snapshot, event, choices, eligible.map(entry => entry.appliedDate), suggestedNum]);
    reviews.push({
      preview: { id, at, address, subject, excerpt: text.slice(0, 500), choices, suggestedNum },
      rowFor(num) {
        const choice = choices.find(choice => choice.num === num);
        if (!choice) return null;
        return {
          appNum: num, date, company: choice.company, role: choice.role,
          channel: "Email", contact: address, notes: receipt,
        };
      },
    });
  }
  return reviews;
}
