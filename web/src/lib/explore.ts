// Client-safe types + codec for the Explorer (job discovery). NO node imports —
// both client components and server routes import this for the shared shapes, so
// the filter contract, the discovered-offer shape, and the stream-event grammar
// can never drift between the two halves. Server-only logic (spawning the scanner,
// writing temp files) lives in lib/core/{scan,portals,pipeline}.ts.

export type AtsSource = "greenhouse" | "lever" | "ashby" | "workday";
export const ATS_SOURCES: AtsSource[] = ["greenhouse", "lever", "ashby", "workday"];
export const ATS_LABEL: Record<AtsSource, string> = {
  greenhouse: "Greenhouse",
  lever: "Lever",
  ashby: "Ashby",
  workday: "Workday",
};

/** The full UI filter state. The keyword/location lists mirror scan.mjs's
 *  buildTitleFilter / buildLocationFilter semantics; sinceDays/ats/limitPerAts map
 *  to scan-ats-full.mjs's --since / --ats / --limit. */
export type ExploreFilters = {
  /** Annual USD floor; 0 = no floor. A posting with no stated salary is kept. */
  salaryMin: number;
  /** Annual USD ceiling; 0 = no ceiling. */
  salaryMax: number;
  /** Empty = every workplace type. A posting that states none is kept. */
  workplace: WorkplaceType[];
  /** Empty = every employment type. A posting that states none is kept. */
  employment: EmploymentType[];
  /** Only these companies (whole name, case-insensitive); empty = any company. */
  onlyCompanies: string[];
  /** Company names to leave out (whole name, case-insensitive). */
  excludeCompanies: string[];
  positive: string[];
  negative: string[];
  allow: string[];
  block: string[];
  blockHard: string[];
  alwaysAllow: string[];
  sinceDays: number;
  ats: AtsSource[];
  limitPerAts: number;
};

/** career-fetch is for jobs in the United States, so every search starts there.
 *  always_allow carries the country too: scan.mjs then also admits "City, ST". */
export const US_LOCATIONS: readonly string[] = ["United States", "USA"];
/** "Remote" counts as a US job. With the US also listed, scan.mjs still drops a
 *  remote posting that names only another place ("Remote - Europe"). */
export const US_ALLOW: readonly string[] = [...US_LOCATIONS, "Remote"];

export const DEFAULT_FILTERS: ExploreFilters = {
  salaryMin: 0,
  salaryMax: 0,
  workplace: [],
  employment: [],
  onlyCompanies: [],
  excludeCompanies: [],
  positive: [],
  negative: [],
  allow: [...US_ALLOW],
  block: [],
  blockHard: [],
  alwaysAllow: [...US_LOCATIONS],
  sinceDays: 7,
  ats: [...ATS_SOURCES],
  limitPerAts: 150,
};

/** Free match level from lib/job-match.mjs: 40% title, 60% JD skills vs the
 *  candidate's resume and verified master-profile facts. Perfect is over 90. */
export type FitBand = "perfect" | "high" | "medium" | "low";

export type WorkplaceType = "remote" | "hybrid" | "onsite";
export const WORKPLACE_TYPES: WorkplaceType[] = ["remote", "hybrid", "onsite"];
export type EmploymentType = "full_time" | "part_time" | "contract" | "temporary" | "internship";
export const EMPLOYMENT_TYPES: EmploymentType[] = ["full_time", "part_time", "contract", "temporary", "internship"];

/** Annual US-dollar salary range a posting states, when it states one. */
export type OfferSalary = { min?: number; max?: number; currency?: string; period?: string };

export type DiscoveredOffer = {
  url: string;
  company: string;
  title: string;
  location: string;
  /** YYYY-MM-DD, or "" when the engine reported n/a (AI offers always "") */
  postedAt: string;
  /** Provider evidence carried through review for the conditional Inbox gate. */
  geographyEvidence?: Record<string, unknown>;
  ats: string;
  source: string;
  /** which positive keyword matched the title (transparency, e.g. "ai" in "Nail") */
  matchedKeyword?: string;
  /** free, zero-token triage hint computed at discovery time from the posting
   *  TITLE vs config/profile.yml target roles (#3260). Recommendation layer
   *  only — filters or orders results only when the user picks a fit filter or
   *  the Fit sort, and never replaces the evaluation score; Evaluate gives the
   *  real A–F.
   *  Scan offers only; AI offers already carry why + confidence. */
  fit?: {
    band: FitBand;
    /** 0-100 */
    score: number;
    /** "skills" when the JD was read and named enough skills; else "title" only. */
    basis?: "skills" | "title";
    /** JD skills found in the candidate's experience, and the ones not found. */
    matched?: string[];
    missing?: string[];
  };
  workplaceType?: WorkplaceType;
  employmentType?: EmploymentType;
  salary?: OfferSalary;
  /** optional free-text ranking signal preserved to pipeline.md by the canonical
   *  writer (scan.mjs formatPipelineOffer). Generic and source-agnostic — an
   *  importer can attach a note; the deterministic scan omits it. */
  note?: string;
  // ── AI-search (modes/discover.md) additions — all optional, so the
  //    deterministic scan offer is unaffected (fields simply absent). ──
  /** present ONLY on AI offers → drives the "unverified" badge. AI finds can't be
   *  liveness-confirmed (AGENTS.md); the scan hits a live ATS API so it omits this. */
  verification?: "unconfirmed";
  /** one-line "why it matched" judgment (the thing a deterministic scan can't give) */
  why?: string;
  /** human freshness ("~5d ago", "unknown") shown when postedAt is "" */
  postedHint?: string;
  confidence?: "low" | "medium" | "high";
};

/** The two discovery surfaces: free deterministic Scan vs token-spending AI search. */
export type ExploreMode = "scan" | "ai";

/** Stream event grammar (NDJSON). `kind` discriminates. Discovery is FREE — the
 *  terminal `done` always carries cost {tokens:0, usd:0}. */
export type ScanEvent =
  | { kind: "start"; ats: string[]; sinceDays: number; limit: number; free: true }
  | { kind: "atsStart"; ats: string; companies: number }
  | { kind: "progress"; ats: string; scanned: number; total: number; matches: number }
  | { kind: "atsDone"; ats: string; unreachable: number }
  | { kind: "offer"; offer: DiscoveredOffer }
  // A re-score once the posting's JD was fetched (it had none in the scan).
  | { kind: "fit"; url: string; fit: NonNullable<DiscoveredOffer["fit"]> }
  | {
      kind: "summary";
      companiesScanned: number;
      unreachable: number;
      matches: number;
      // Authoritative degraded-vs-empty signals from the scanner's --json mode (#1199).
      // Absent on older local checkouts (the legacy human-stdout parse can't supply them).
      companiesAvailable?: number;
      capHit?: boolean;
      datasetStatus?: Record<string, "ok" | "stale" | "empty">;
      postingsDroppedNoDate?: number;
      // Sources whose results are missing (ran out of time or crashed) while the
      // others finished — a partial result, never "all caught up".
      incomplete?: string[];
    }
  | { kind: "log"; line: string }
  | { kind: "error"; message: string }
  | { kind: "done"; count: number; offers: DiscoveredOffer[]; cost?: { tokens: number; usd: number } };

// cleanChips is defined in clean-chips.mjs (plain JS) so it can be shared
// with the test suite without a TypeScript runner. Import for internal use
// and re-export for external consumers (filter-builder.tsx, etc.).
import { cleanChips } from "./clean-chips.mjs";
import { joinChipParam, splitChipParam } from "./chip-text.mjs";
export { cleanChips };

function clampNum(v: unknown, lo: number, hi: number, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, Math.round(n)));
}

function cleanEnum<T extends string>(v: unknown, allowed: readonly T[]): T[] {
  const arr = Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : [];
  const out = arr
    .map((a) => String(a).trim().toLowerCase().replace(/[\s-]+/g, "_"))
    .filter((a): a is T => (allowed as readonly string[]).includes(a));
  return Array.from(new Set(out));
}

function cleanAts(v: unknown): AtsSource[] {
  if (!Array.isArray(v)) return [...ATS_SOURCES];
  const out = v
    .map((a) => String(a).toLowerCase())
    .filter((a): a is AtsSource => (ATS_SOURCES as string[]).includes(a));
  return out.length ? Array.from(new Set(out)) : [...ATS_SOURCES];
}

/** Apply a (possibly partial) action/assistant patch onto a base. The assistant
 *  emits {positive,negative,allow,block,alwaysAllow,since,ats,limit}. With
 *  merge=true, list fields are ADDED to the base; otherwise the given fields
 *  REPLACE. Unspecified fields are left as-is. */
export function parseExplorePatch(
  raw: Record<string, unknown>,
  base: ExploreFilters = DEFAULT_FILTERS,
  merge = false,
): ExploreFilters {
  const next: ExploreFilters = {
    ...DEFAULT_FILTERS,
    ...base,
    ats: [...base.ats],
    workplace: [...(base.workplace ?? [])],
    employment: [...(base.employment ?? [])],
    onlyCompanies: [...(base.onlyCompanies ?? [])],
    excludeCompanies: [...(base.excludeCompanies ?? [])],
  };
  const lists: [keyof ExploreFilters, string][] = [
    ["positive", "positive"],
    ["negative", "negative"],
    ["allow", "allow"],
    ["block", "block"],
    ["blockHard", "blockHard"],
    ["alwaysAllow", "alwaysAllow"],
    ["onlyCompanies", "onlyCompanies"],
    ["excludeCompanies", "excludeCompanies"],
  ];
  for (const [field, key] of lists) {
    if (raw[key] === undefined) continue;
    const incoming = cleanChips(raw[key]);
    next[field] = (merge ? cleanChips([...((base[field] as string[] | undefined) ?? []), ...incoming]) : incoming) as never;
  }
  if (raw.since !== undefined) next.sinceDays = clampNum(raw.since, 1, 60, base.sinceDays);
  if (raw.sinceDays !== undefined) next.sinceDays = clampNum(raw.sinceDays, 1, 60, base.sinceDays);
  if (raw.limit !== undefined) next.limitPerAts = clampNum(raw.limit, 50, 500, base.limitPerAts);
  if (raw.limitPerAts !== undefined) next.limitPerAts = clampNum(raw.limitPerAts, 50, 500, base.limitPerAts);
  if (raw.ats !== undefined) next.ats = cleanAts(raw.ats);
  // Salary in annual USD, capped at $2M so a typo can't hide every posting.
  if (raw.salaryMin !== undefined) next.salaryMin = clampNum(raw.salaryMin, 0, 2_000_000, base.salaryMin ?? 0);
  if (raw.salaryMax !== undefined) next.salaryMax = clampNum(raw.salaryMax, 0, 2_000_000, base.salaryMax ?? 0);
  if (next.salaryMax && next.salaryMin > next.salaryMax) next.salaryMax = 0;
  if (raw.workplace !== undefined) next.workplace = cleanEnum(raw.workplace, WORKPLACE_TYPES);
  if (raw.employment !== undefined) next.employment = cleanEnum(raw.employment, EMPLOYMENT_TYPES);
  return next;
}

/** URL <-> filters codec (so a search is shareable/restorable). */
export function filtersToParams(f: ExploreFilters): string {
  const sp = new URLSearchParams();
  // An entry that holds a comma ("Portland, OR") is written in quotes, so the
  // reader does not split it in two (#7424). Others are written as before.
  if (f.positive.length) sp.set("q", joinChipParam(f.positive));
  if (f.negative.length) sp.set("not", joinChipParam(f.negative));
  if (f.allow.length) sp.set("loc", joinChipParam(f.allow));
  if (f.block.length) sp.set("noloc", joinChipParam(f.block));
  if (f.blockHard.length) sp.set("hardno", joinChipParam(f.blockHard));
  if (f.alwaysAllow.length) sp.set("home", joinChipParam(f.alwaysAllow));
  if (f.sinceDays !== DEFAULT_FILTERS.sinceDays) sp.set("since", String(f.sinceDays));
  if (f.ats.length !== ATS_SOURCES.length) sp.set("ats", f.ats.join(","));
  if (f.limitPerAts !== DEFAULT_FILTERS.limitPerAts) sp.set("limit", String(f.limitPerAts));
  if (f.salaryMin) sp.set("salmin", String(f.salaryMin));
  if (f.salaryMax) sp.set("salmax", String(f.salaryMax));
  if (f.workplace?.length) sp.set("work", f.workplace.join(","));
  if (f.employment?.length) sp.set("type", f.employment.join(","));
  if (f.onlyCompanies?.length) sp.set("company", joinChipParam(f.onlyCompanies));
  if (f.excludeCompanies?.length) sp.set("nocompany", joinChipParam(f.excludeCompanies));
  return sp.toString();
}

export function paramsToFilters(sp: URLSearchParams, base: ExploreFilters = DEFAULT_FILTERS): ExploreFilters {
  const split = (s: string | null) => (s ? splitChipParam(s) : undefined);
  return parseExplorePatch(
    {
      positive: split(sp.get("q")),
      negative: split(sp.get("not")),
      allow: split(sp.get("loc")),
      block: split(sp.get("noloc")),
      blockHard: split(sp.get("hardno")),
      alwaysAllow: split(sp.get("home")),
      since: sp.get("since") ?? undefined,
      ats: split(sp.get("ats")),
      limit: sp.get("limit") ?? undefined,
      salaryMin: sp.get("salmin") ?? undefined,
      salaryMax: sp.get("salmax") ?? undefined,
      workplace: sp.get("work") ?? undefined,
      employment: sp.get("type") ?? undefined,
      onlyCompanies: split(sp.get("company")),
      excludeCompanies: split(sp.get("nocompany")),
    },
    base,
  );
}

/** AI-search URL codec (so an AI hunt is shareable/restorable). */
export function aiToParams(intent: string): string {
  const sp = new URLSearchParams();
  sp.set("mode", "ai");
  if (intent.trim()) sp.set("intent", intent.trim());
  return sp.toString();
}

export function paramsToAi(sp: URLSearchParams): string | null {
  if (sp.get("mode") !== "ai") return null;
  return sp.get("intent") ?? "";
}

/** Is the search broad enough that "nothing found" means "you're current"
 *  (good news) rather than "loosen your filters" (actionable)? */
export function isBroadSearch(f: ExploreFilters): boolean {
  // The default US location is the whole market, not a narrowing.
  const usOnly = f.allow.every((a) => US_ALLOW.includes(a));
  return f.positive.length <= 1 && f.block.length === 0 && usOnly;
}
