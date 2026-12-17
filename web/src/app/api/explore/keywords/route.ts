import { pathToFileURL } from "node:url";
import { careerOpsRoot, rootScript } from "@/lib/career-fetch";
import { getProfilePath } from "@/lib/core/profile-path.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Suggestion = { keyword: string; tier: "core" | "related" | "stretch"; from: string };
type KeywordModule = {
  loadKeywordInputs: (dataRoot: string, profilePath: string) => unknown;
  suggestKeywords: (input: unknown) => { suggestions: Suggestion[]; skills: string[]; salary: { min: number; max: number } | null };
};

// Job-search keywords proposed from the candidate's own resume.md,
// config/profile.yml and verified master-profile facts (lib/search-keywords.mjs).
// Read-only and free: no model call, and nothing is written. The page shows the
// keywords; the user picks which to search.
export async function GET() {
  try {
    const mod = (await import(/* webpackIgnore: true */ pathToFileURL(rootScript("lib/search-keywords")).href)) as KeywordModule;
    const root = careerOpsRoot();
    const out = mod.suggestKeywords(mod.loadKeywordInputs(root, getProfilePath(root)));
    return Response.json({ available: true, suggestions: out.suggestions, salary: out.salary, skillCount: out.skills.length });
  } catch {
    return Response.json({ available: false, suggestions: [], salary: null, skillCount: 0 });
  }
}
