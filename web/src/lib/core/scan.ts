import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as yaml from "js-yaml";
import { careerOpsRoot, rootScript } from "@/lib/career-fetch";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { writeTempPortals, cleanupTempPortals } from "./portals";
import { profileTargetKeywords } from "@/lib/profile-keywords.mjs";
import { getProfilePath, coreProfileEnv } from "@/lib/core/profile-path.mjs";
import { passesOfferFilters } from "@/lib/offer-filters.mjs";
import { resolveScanTimeoutMs, scanTimeoutMessage } from "./scan-timeout.mjs";
import {
  ATS_LABEL,
  ATS_SOURCES,
  type AtsSource,
  type DiscoveredOffer,
  type EmploymentType,
  type ExploreFilters,
  type FitBand,
  type OfferSalary,
  type ScanEvent,
  type WorkplaceType,
} from "@/lib/explore";
import { mergeScanResults, timedOutMessage } from "./scan-merge.mjs";
import { parseScanJsonStdout } from "./scan-json.mjs";
import { scannerArgs } from "./scan-args.mjs";

export type { DiscoveredOffer, ScanEvent, AtsSource } from "@/lib/explore";
export { ATS_SOURCES } from "@/lib/explore";

/**
 * ACL for the discovery engine — orchestrates the REAL core scanner
 * `scan-ats-full.mjs` (reverse ATS discovery, a contract entry-point). We run it
 * with `--dry-run` so it writes NOTHING (the user reviews + chooses), point it at
 * an EPHEMERAL filter file (never the user's portals.yml), and surface its results.
 *
 * DISCOVERY IS FREE — zero LLM tokens (pure HTTP + JSON). Only evaluation costs
 * tokens, and that is triggered explicitly elsewhere.
 *
 * Two parse paths, chosen by probing the local scanner's source:
 *  • `--json` (#1199): stdout = ONE authoritative object (human progress → stderr),
 *    carrying capHit / datasetStatus / postingsDroppedNoDate so we can tell a
 *    DEGRADED scan (capped, stale/unreachable dataset, postings dropped for no date)
 *    from a genuinely EMPTY one. Preferred.
 *  • legacy: older local checkouts lack `--json`; we parse the human stdout text
 *    (convenient but not formally stable) and infer a looser summary.
 */

const OFFER_RE = /^\s*\+\s+\[([^\]]+)\]\s+(\S+)\s+\|\s+(.+)$/;
const ATS_START_RE = /⚙\s+(\S+)\s+—\s+(\d+)\s+companies/;
const PROGRESS_RE = /(\d+)\/(\d+)\s+scanned,\s+(\d+)\s+total matches/;
const ATS_DONE_RE = /done \((\d+) unreachable boards skipped\)/;
const COMPANIES_RE = /Companies scanned:\s+(\d+)/;
const UNREACHABLE_RE = /Unreachable boards:\s+(\d+)/;
const SUMMARY_RE = /New matches:\s+(\d+)/;

function firstMatch(title: string, positives: string[]): string | undefined {
  const lower = title.toLowerCase();
  for (const k of positives) if (k && lower.includes(k.toLowerCase())) return k;
  return undefined;
}

/**
 * Profile target roles for the free fit band (#3260), loaded ONCE per scan run
 * (tolerantly: missing/unreadable profile.yml just means no chips — same
 * posture as seedExploreFilters in portals.ts). Annotation only: the result
 * never feeds filtering, ordering, or the summary counts.
 */
export function loadProfileTargets(): string[] {
  try {
    const doc = yaml.load(fs.readFileSync(getProfilePath(careerOpsRoot()), "utf8"));
    return profileTargetKeywords(doc && typeof doc === "object" ? (doc as Record<string, unknown>) : null);
  } catch {
    return [];
  }
}

// ── Four-level match (lib/job-match.mjs) ────────────────────────────────────
// 40% title vs the profile's target roles, 60% the JD's skills vs the
// candidate's own: resume.md plus the VERIFIED facts in data/career-profile.yml.
// Free (no model call). Never feeds the evaluation's 1-5 score.

type CoreMatch = {
  level: FitBand;
  score: number;
  basis: "skills" | "title";
  matched: string[];
  missing: string[];
};
type JobMatchModule = {
  matchJob: (job: { title: string; description?: string | null }, c: { targets: string[]; skills: Set<string> }) => CoreMatch | null;
  candidateSkills: (texts: string[]) => Set<string>;
  verifiedProfileTexts: (profile: unknown) => string[];
};
type JdFetchModule = {
  fetchJdViaKnownApi: (url: string, textCap?: number, timeoutMs?: number) => Promise<{ text?: string } | null>;
};

export type Matcher = {
  /** null when the core has no lib/job-match.mjs (an older checkout). */
  match: ((title: string, description?: string | null) => DiscoveredOffer["fit"] | undefined) | null;
  /** JD fetcher for postings the scan carried no description for; null if unavailable. */
  fetchJd: ((url: string) => Promise<string | null>) | null;
};

/** At most this many skills of each list reach the card. */
const FIT_SKILL_LIST_CAP = 12;
/** JD fetches for postings the scan returned without a description, per run. */
export const JD_FETCH_LIMIT = 60;
const JD_FETCH_CONCURRENCY = 4;
const JD_FETCH_TIMEOUT_MS = 10_000;
const JD_TEXT_CAP = 20_000;
/** After the scan ends, wait at most this long for the JD fetches still running. */
const JD_FETCH_DRAIN_MS = 45_000;

function readText(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/** The candidate's skill texts: resume.md and the verified master-profile facts. */
function candidateTexts(mod: JobMatchModule): string[] {
  const root = careerOpsRoot();
  const texts: string[] = [];
  const resume = readText(path.join(root, "resume.md"));
  if (resume) texts.push(resume);
  const profileSrc = readText(path.join(root, "data", "career-profile.yml"));
  if (profileSrc) {
    try {
      texts.push(...mod.verifiedProfileTexts(yaml.load(profileSrc)));
    } catch {
      /* a malformed master profile adds nothing; resume.md still counts */
    }
  }
  return texts;
}

/**
 * Build the per-run matcher. Never throws: a missing core module or profile
 * just means no fit chip (or a title-only one), never a failed scan.
 */
export async function loadMatcher(filters: ExploreFilters): Promise<Matcher> {
  const profileTargets = loadProfileTargets();
  // With no target roles in profile.yml, the search keywords stand in for them.
  const targets = profileTargets.length ? profileTargets : filters.positive;
  let match: Matcher["match"] = null;
  try {
    const mod = (await import(/* webpackIgnore: true */ pathToFileURL(rootScript("lib/job-match")).href)) as JobMatchModule;
    const skills = mod.candidateSkills(candidateTexts(mod));
    match = (title, description) => {
      const m = mod.matchJob({ title, description }, { targets, skills });
      if (!m) return undefined;
      return {
        band: m.level,
        score: m.score,
        basis: m.basis,
        ...(m.matched.length ? { matched: m.matched.slice(0, FIT_SKILL_LIST_CAP) } : {}),
        ...(m.missing.length ? { missing: m.missing.slice(0, FIT_SKILL_LIST_CAP) } : {}),
      };
    };
  } catch {
    match = null;
  }
  let fetchJd: Matcher["fetchJd"] = null;
  if (match) {
    try {
      // browser-extract.mjs pulls in Playwright helpers at load; only the
      // known-API path runs here (plain HTTPS to the ATS), never a browser.
      const jd = (await import(/* webpackIgnore: true */ pathToFileURL(rootScript("browser-extract")).href)) as JdFetchModule;
      fetchJd = async (url) => {
        try {
          const r = await jd.fetchJdViaKnownApi(url, JD_TEXT_CAP, JD_FETCH_TIMEOUT_MS);
          return r && typeof r.text === "string" && r.text.trim() ? r.text : null;
        } catch {
          return null;
        }
      };
    } catch {
      fetchJd = null;
    }
  }
  return { match, fetchJd };
}

/** Spread-in helper: {} when there is no match (keeps `fit` absent, not undefined). */
function fitField(matcher: Matcher | undefined, title: string, description?: string | null): { fit: NonNullable<DiscoveredOffer["fit"]> } | Record<string, never> {
  const fit = matcher?.match?.(title, description);
  return fit ? { fit } : {};
}

/**
 * Fetches the JD for postings the scan returned without one, a few at a time,
 * and re-scores them. Each re-score goes out as a `fit` event so the card
 * updates in place.
 */
export class JdFiller {
  private queue: DiscoveredOffer[] = [];
  private running = 0;
  private started = 0;
  private idle: (() => void)[] = [];
  private matcher: Matcher;
  private onEvent: (e: ScanEvent) => void;
  private limit: number;
  constructor(matcher: Matcher, onEvent: (e: ScanEvent) => void, limit = JD_FETCH_LIMIT) {
    this.matcher = matcher;
    this.onEvent = onEvent;
    this.limit = limit;
  }

  add(offer: DiscoveredOffer): void {
    if (!this.matcher.fetchJd || !this.matcher.match || this.started + this.queue.length >= this.limit) return;
    this.queue.push(offer);
    this.pump();
  }

  private pump(): void {
    while (this.running < JD_FETCH_CONCURRENCY && this.queue.length) {
      const offer = this.queue.shift()!;
      this.running++;
      this.started++;
      void this.fill(offer).finally(() => {
        this.running--;
        this.pump();
        if (!this.running && !this.queue.length) for (const r of this.idle.splice(0)) r();
      });
    }
  }

  private async fill(offer: DiscoveredOffer): Promise<void> {
    const text = await this.matcher.fetchJd!(offer.url);
    if (!text) return;
    const fit = this.matcher.match!(offer.title, text);
    if (!fit) return;
    offer.fit = fit;
    this.onEvent({ kind: "fit", url: offer.url, fit });
  }

  /** Resolves when every fetch is done, or after `ms`; queued ones not yet started are dropped. */
  drain(ms = JD_FETCH_DRAIN_MS): Promise<void> {
    if (!this.running && !this.queue.length) return Promise.resolve();
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.queue.length = 0;
        resolve();
      }, ms);
      this.idle.push(() => {
        clearTimeout(t);
        resolve();
      });
    });
  }
}

/** Shared by every child of one run. */
type Sink = {
  offers: DiscoveredOffer[];
  seen: Set<string>;
  matcher?: Matcher;
  filler?: JdFiller;
  /** Postings the salary / workplace / employment / company filters hid. */
  filtered: number;
};

const WORKPLACE: Record<string, WorkplaceType> = { remote: "remote", hybrid: "hybrid", onsite: "onsite" };
const EMPLOYMENT = new Set<string>(["full_time", "part_time", "contract", "temporary", "internship"]);

function ingestJsonOffer(
  o: JsonOffer,
  currentAts: string,
  filters: ExploreFilters,
  sink: Sink,
  onEvent: (e: ScanEvent) => void,
): void {
  const { seen, offers } = sink;
  const url = (o.url || "").trim();
  if (!url || seen.has(url) || !o.company || !o.title) return;
  seen.add(url);
  const source = o.source || `${currentAts}-full`;
  const workplaceType = WORKPLACE[String(o.workplaceType || "").toLowerCase()];
  const employmentType = EMPLOYMENT.has(String(o.employmentType || "")) ? (o.employmentType as EmploymentType) : undefined;
  const salary = o.salary && typeof o.salary === "object" ? o.salary : undefined;
  const offer: DiscoveredOffer = {
    company: o.company,
    title: o.title,
    location: o.location || "",
    ...(o.geographyEvidence ? { geographyEvidence: o.geographyEvidence } : {}),
    postedAt: o.postedAt || "",
    ats: source.replace(/-full$/, ""),
    source,
    url,
    matchedKeyword: firstMatch(o.title, filters.positive),
    ...(workplaceType ? { workplaceType } : {}),
    ...(employmentType ? { employmentType } : {}),
    ...(salary ? { salary } : {}),
  };
  if (!passesOfferFilters(offer, filters)) {
    sink.filtered++;
    return;
  }
  // The description is read here and never sent to the browser.
  const description = typeof o.description === "string" && o.description.trim() ? o.description : null;
  Object.assign(offer, fitField(sink.matcher, o.title, description));
  offers.push(offer);
  onEvent({ kind: "offer", offer });
  if (!description || offer.fit?.basis === "title") sink.filler?.add(offer);
}

/** Mirrors `parseLiveOfferLine` in scan-ats-full.mjs — keep the two in sync. */
function parseLiveOfferLine(line: string): JsonOffer | null {
  const raw = line.trim();
  const start = raw.indexOf("{");
  if (start < 0) return null;
  try {
    const ev = JSON.parse(raw.slice(start)) as JsonOffer & { kind?: string };
    if (ev?.kind !== "offer") return null;
    const url = (ev.url || "").trim();
    if (!url || !ev.company || !ev.title) return null;
    return ev;
  } catch {
    return null;
  }
}

function parseOfferLine(source: string, date: string, rest: string): Omit<DiscoveredOffer, "url"> | null {
  const fields = rest.split(" | ");
  if (fields.length < 2) return null;
  const company = fields[0].trim();
  const title = fields[1].trim();
  const location = fields.slice(2).join(" | ").trim();
  if (!company || !title) return null;
  return {
    company,
    title,
    location: location === "N/A" ? "" : location,
    postedAt: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "",
    ats: source.replace(/-full$/, ""),
    source,
  };
}

// Does the user's LOCAL scanner support the --json contract (#1199)? Probe the
// source (cheap, no spawn) so older checkouts fall back instead of breaking on an
// unknown flag — the web is local-first, so the version is whatever they installed.
export function scannerSupportsJson(): boolean {
  try {
    const src = fs.readFileSync(rootScript("scan-ats-full"), "utf8");
    return src.includes("--json") && src.includes("capHit");
  } catch {
    return false;
  }
}

type JsonOffer = {
  geographyEvidence?: Record<string, unknown>;
  company?: string;
  title?: string;
  url?: string;
  location?: string | null;
  postedAt?: string | null;
  source?: string;
  workplaceType?: string;
  employmentType?: string;
  salary?: OfferSalary;
  /** Scan-side only: scored, then dropped before the offer reaches the client. */
  description?: string;
};
type ScanJson = {
  companiesAvailable?: number;
  companiesScanned?: number;
  capHit?: boolean;
  datasetStatus?: Record<string, "ok" | "stale" | "empty">;
  postingsKept?: number;
  postingsDroppedNoDate?: number;
  unreachableBoards?: number;
  stoppedEarly?: boolean;
  offers?: JsonOffer[];
};

// Scan budget (ms) from config/profile.yml `scan.timeout_seconds` — the same
// place `scan.extractor` lives. Never throws: a missing/malformed profile keeps
// the default (a broken config must not block scanning).
export function readScanTimeoutMs(): number {
  try {
    const parsed = yaml.load(fs.readFileSync(getProfilePath(careerOpsRoot()), "utf8"));
    return resolveScanTimeoutMs(parsed);
  } catch {
    return resolveScanTimeoutMs(undefined);
  }
}

type ScannerRun = {
  /** --json mode: the parsed result object, or null if the child produced none. */
  json: ScanJson | null;
  /** Killed at the deadline. */
  timedOut: boolean;
  /** Spawn/runtime failure message, when the child never produced a result. */
  failed?: string;
};

/**
 * Run ONE scan-ats-full.mjs child over `ats`, stopped after `timeoutMs`. Live
 * progress is forwarded as it arrives. Offers the child surfaces while it runs
 * (live stderr lines in --json mode, the human stdout in legacy mode) go into
 * `sink`, which every child of one run shares so no offer is emitted twice. In
 * --json mode the parsed result is returned for the caller to merge.
 */
function runScanner(
  ats: string[],
  useJson: boolean,
  filters: ExploreFilters,
  tempPortals: string,
  onEvent: (e: ScanEvent) => void,
  sink: Sink,
  timeoutMs: number,
): Promise<ScannerRun> {
  return new Promise((resolve) => {
    const args = [
      rootScript("scan-ats-full"),
      ...scannerArgs({ ats, json: useJson, sinceDays: filters.sinceDays, limitPerAts: filters.limitPerAts }),
    ];

    const child = spawn(process.execPath, args, {
      cwd: resolveCodeRoot(process.cwd(), process.env),
      env: { ...coreProfileEnv(careerOpsRoot()), CAREER_OPS_PORTALS: tempPortals },
      // windowsHide: see api/doctor/route.ts — a stale inherited console kills
      // every child with 0xC0000142 on Windows; never inherit one.
      windowsHide: true,
    });

    const { offers, seen } = sink;
    let currentAts: string = ats[0] || "";
    let pending: Omit<DiscoveredOffer, "url"> | null = null;
    let companiesScanned = 0;
    let unreachable = 0;
    let outBuf = "";
    let errBuf = "";
    let jsonOut = ""; // --json mode: the single stdout object accumulates here

    // A broad ATS sweep can legitimately outlast the default budget (the scanner
    // probes every company in a source, not just --limit of them). Extend it in
    // config/profile.yml via scan.timeout_seconds. If our own timer fires, remember
    // it so the caller can say so honestly (and the scanner flushes the
    // matches found so far as a partial --json result on SIGTERM).
    let timedOut = false;
    let hardKiller: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const settle = (run: ScannerRun) => {
      if (settled) return;
      settled = true;
      clearTimeout(killer);
      if (hardKiller) clearTimeout(hardKiller);
      resolve(run);
    };

    const killer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      // Grace period: if the child can't flush its partial JSON and exit, force it
      // so a wedged scan can't hold the request open to the route's maxDuration.
      hardKiller = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }, 5_000);
    }, timeoutMs);

    // Live progress (atsStart / progress / atsDone) — in --json mode these human
    // lines arrive on STDERR; in legacy mode on STDOUT (handled inside handleLine).
    const handleProgressLine = (line: string) => {
      const live = parseLiveOfferLine(line);
      if (live) {
        ingestJsonOffer(live, currentAts, filters, sink, onEvent);
        return true;
      }
      const atsM = line.match(ATS_START_RE);
      if (atsM) {
        currentAts = atsM[1];
        onEvent({ kind: "atsStart", ats: atsM[1], companies: Number(atsM[2]) });
        return false;
      }
      const progM = line.match(PROGRESS_RE);
      if (progM) {
        onEvent({ kind: "progress", ats: currentAts, scanned: Number(progM[1]), total: Number(progM[2]), matches: Number(progM[3]) });
        return false;
      }
      const doneAtsM = line.match(ATS_DONE_RE);
      if (doneAtsM) {
        onEvent({ kind: "atsDone", ats: currentAts, unreachable: Number(doneAtsM[1]) });
      }
      return false;
    };

    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (pending && /^https?:\/\//i.test(trimmed)) {
        const url = trimmed.split(/\s+/)[0];
        if (!seen.has(url)) {
          seen.add(url);
          const offer: DiscoveredOffer = { ...pending, url, matchedKeyword: firstMatch(pending.title, filters.positive) };
          if (passesOfferFilters(offer, filters)) {
            Object.assign(offer, fitField(sink.matcher, pending.title));
            offers.push(offer);
            onEvent({ kind: "offer", offer });
            sink.filler?.add(offer);
          } else {
            sink.filtered++;
          }
        }
        pending = null;
        return;
      }
      if (pending) pending = null;

      const offerM = line.match(OFFER_RE);
      if (offerM) {
        pending = parseOfferLine(offerM[1], offerM[2], offerM[3]);
        return;
      }
      const atsM = line.match(ATS_START_RE);
      if (atsM) {
        currentAts = atsM[1];
        onEvent({ kind: "atsStart", ats: atsM[1], companies: Number(atsM[2]) });
        return;
      }
      const progM = line.match(PROGRESS_RE);
      if (progM) {
        onEvent({ kind: "progress", ats: currentAts, scanned: Number(progM[1]), total: Number(progM[2]), matches: Number(progM[3]) });
        return;
      }
      const doneAtsM = line.match(ATS_DONE_RE);
      if (doneAtsM) {
        onEvent({ kind: "atsDone", ats: currentAts, unreachable: Number(doneAtsM[1]) });
        return;
      }
      const compM = line.match(COMPANIES_RE);
      if (compM) {
        companiesScanned = Number(compM[1]);
        return;
      }
      const unreachM = line.match(UNREACHABLE_RE);
      if (unreachM) {
        unreachable = Number(unreachM[1]);
        return;
      }
      const sumM = line.match(SUMMARY_RE);
      if (sumM) {
        onEvent({ kind: "summary", companiesScanned, unreachable, matches: Number(sumM[1]) });
        return;
      }
    };

    child.stdout.on("data", (d: Buffer) => {
      if (useJson) {
        jsonOut += d.toString(); // one JSON object — parsed at close
        return;
      }
      outBuf += d.toString();
      const parts = outBuf.split(/\r\n|\r|\n/);
      outBuf = parts.pop() ?? "";
      for (const p of parts) handleLine(p);
    });
    child.stderr.on("data", (d: Buffer) => {
      errBuf += d.toString();
      const parts = errBuf.split(/\r?\n/);
      errBuf = parts.pop() ?? "";
      for (const p of parts) {
        if (!p.trim()) continue;
        if (useJson) {
          // human progress + live offer JSON live on stderr in --json mode
          if (handleProgressLine(p)) continue;
        }
        onEvent({ kind: "log", line: p.trim() });
      }
    });

    child.on("error", (e) => {
      settle({ json: null, timedOut, failed: e instanceof Error ? e.message : "scanner failed to start" });
    });
    child.on("close", () => {
      if (useJson) {
        const j = parseScanJsonStdout(jsonOut) as ScanJson | null;
        settle({ json: j && Array.isArray(j.offers) ? j : null, timedOut });
        return;
      }
      if (outBuf.trim()) handleLine(outBuf);
      settle({ json: null, timedOut });
    });
  });
}

const NO_OUTPUT = "The scanner returned no readable output.";

export async function runDiscovery(filters: ExploreFilters, onEvent: (e: ScanEvent) => void): Promise<DiscoveredOffer[]> {
  const tempPortals = writeTempPortals(filters);
  const ats = (filters.ats.length ? filters.ats : [...ATS_SOURCES]).filter((a) => (ATS_SOURCES as readonly string[]).includes(a));
  const useJson = scannerSupportsJson();
  // Read once per run: every child gets the same budget, and the copy quotes it
  // exactly (a 1.5s budget must not read as 2s).
  const timeoutMs = readScanTimeoutMs();
  const deadlineSec = timeoutMs / 1000;
  const matcher = await loadMatcher(filters);
  const label = (a: string) => ATS_LABEL[a as AtsSource] ?? a;
  // One sink for the whole run: offers streamed live by any child land here
  // deduped by URL, and the final --json results below go through the same set.
  const sink: Sink = {
    offers: [],
    seen: new Set<string>(),
    matcher,
    filler: new JdFiller(matcher, onEvent),
    filtered: 0,
  };
  const finish = async () => {
    await sink.filler?.drain();
    if (sink.filtered) {
      onEvent({
        kind: "log",
        line: `${sink.filtered} posting${sink.filtered === 1 ? "" : "s"} hidden by the salary, workplace, employment-type or company filters.`,
      });
    }
  };

  try {
    if (!useJson) {
      // Older checkouts: one child, human-stdout parse. It streams offers as they
      // arrive, so the ones collected so far are returned; a deadline kill still
      // says so instead of ending silently.
      const run = await runScanner(ats, false, filters, tempPortals, onEvent, sink, timeoutMs);
      if (run.failed) onEvent({ kind: "error", message: run.failed });
      else if (run.timedOut) onEvent({ kind: "error", message: scanTimeoutMessage(timeoutMs) });
      await finish();
      return sink.offers;
    }

    // --json: one child per source, in parallel (see scan-merge.mjs for why).
    // Dry runs write no scanner state and each source caches its own dataset
    // file, so the children don't contend.
    const runs = await Promise.all(
      ats.map((a) => runScanner([a], true, filters, tempPortals, onEvent, sink, timeoutMs)),
    );

    const { offers } = sink;
    const finished: ScanJson[] = [];
    runs.forEach((run, i) => {
      if (!run.json) return;
      finished.push(run.json);
      for (const o of run.json.offers ?? []) ingestJsonOffer(o, ats[i], filters, sink, onEvent);
    });
    await finish();

    // A child stopped at the deadline flushes what it found so far as a partial
    // result (`stoppedEarly`), so having a result no longer means the source
    // finished: its offers and counts are kept, and it is still named as incomplete.
    const stopped = runs.map((r) => r.timedOut || r.json?.stoppedEarly === true);
    const timedOut = ats.filter((_, i) => stopped[i]);
    const incomplete = ats.filter((_, i) => !runs[i].json || stopped[i]);

    if (finished.length === 0) {
      const failed = runs.find((r) => r.failed)?.failed;
      onEvent({
        kind: "error",
        message: timedOut.length ? timedOutMessage(timedOut.map(label), deadlineSec) : failed || NO_OUTPUT,
      });
      return offers;
    }

    if (timedOut.length) {
      const message = timedOutMessage(timedOut.map(label), deadlineSec);
      // No source finished: the timeout is the outcome, as when a stopped child
      // printed nothing. Otherwise it is a note beside the sources that finished.
      onEvent(incomplete.length === ats.length ? { kind: "error", message } : { kind: "log", line: message });
    }
    onEvent({
      kind: "summary",
      ...mergeScanResults(finished, offers.length),
      ...(incomplete.length ? { incomplete } : {}),
    });
    return offers;
  } finally {
    cleanupTempPortals(tempPortals);
  }
}
