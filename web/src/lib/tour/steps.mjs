// The first-run product tour: which element each step highlights and what it
// says. Pure data plus small helpers, so node --test checks the order and the
// fallbacks without a browser (tests/lib/product-tour.test.mjs).
//
// `targets` is tried in order; the first `[data-tour="…"]` element on the page
// is highlighted. The resume drop box exists only on a fresh install, so that
// step falls back to the Resume link in the sidebar. A step whose targets are
// all missing (a collapsed sidebar, a phone layout) shows as a centered card.
// Every string is English source text for t(); zh-TW.mjs holds the
// translations.

export const TOUR_STORAGE_KEY = "career-fetch:tour";
export const TOUR_VERSION = 1;

/** @typedef {{ id: string, targets: string[], title: string, body: string }} TourStep */

/** @type {readonly TourStep[]} */
export const TOUR_STEPS = Object.freeze([
  {
    id: "connect-ai",
    targets: ["nav:/config"],
    title: "1. Connect your AI",
    body: "Open Config and pick the AI CLI already on this computer, such as Claude Code. Scoring jobs and tailoring resumes run on it. Until one is connected you can browse, but nothing gets scored.",
  },
  {
    id: "resume",
    targets: ["resume", "nav:/cv"],
    title: "2. Add your resume",
    body: "Paste your resume or drop a .md / .txt file. Every score and every tailored resume is built from it, and nothing is ever added that it does not say.",
  },
  {
    id: "profile",
    targets: ["ask"],
    title: "3. Tell it what you want",
    body: "Ask the assistant to set up your target roles, salary and location. Answer in plain language; it writes the settings files for you and shows each change before saving it.",
  },
  {
    id: "portals",
    targets: ["nav:/portals"],
    title: "4. Choose companies to watch",
    body: "Portals lists the companies and job keywords to scan. Scans put new openings in your Inbox for free; only scoring one uses tokens.",
  },
  {
    id: "evaluate",
    targets: ["nav:/workspace"],
    title: "5. Score a job",
    body: "Paste a job link here. You get a fit score, a report on why, and a resume tailored to that posting. Below 4.0/5 it recommends not applying.",
  },
  {
    id: "pipeline",
    targets: ["nav:/pipeline"],
    title: "6. Track every application",
    body: "Pipeline holds every job you scored. After you apply yourself, change its status here: Applied, Interview, Offer or Rejected. career-fetch never submits anything for you.",
  },
  {
    id: "followups",
    targets: ["nav:/followups"],
    title: "7. Follow up on time",
    body: "Follow-ups lists applications that went quiet and are due a nudge, with a draft you can edit and send yourself.",
  },
  {
    id: "today",
    targets: ["nav:/"],
    title: "8. Start each day on Today",
    body: "Today gathers what needs you now: new openings, follow-ups due, and roles waiting for your decision.",
  },
  {
    id: "done",
    targets: ["tour-launcher", "language"],
    title: "9. That's the loop",
    body: "Replay this tour any time with the compass icon at the bottom of the sidebar. To switch the interface to Traditional Chinese, use the globe icon next to it.",
  },
]);

/**
 * The tour's saved state, read defensively: anything unreadable is "never
 * seen", so the welcome prompt shows instead of the page breaking.
 * @param {string | null} raw
 * @returns {{ status: "unseen" | "done" | "dismissed", version: number }}
 */
export function parseTourState(raw) {
  try {
    const v = JSON.parse(raw ?? "null");
    if (v && (v.status === "done" || v.status === "dismissed") && Number.isInteger(v.version)) {
      return { status: v.status, version: v.version };
    }
  } catch {
    // fall through
  }
  return { status: "unseen", version: 0 };
}

/**
 * Whether to offer the tour on load: never seen it, or seen an older tour.
 * A dismissal counts as seen, so "Not now" is not asked again every visit.
 * @param {{ status: string, version: number }} state
 */
export function shouldOfferTour(state) {
  return state.status === "unseen" || state.version < TOUR_VERSION;
}

/**
 * The first target of a step that is present, or null for a centered card.
 * @param {TourStep} step
 * @param {(name: string) => boolean} exists
 */
export function resolveTarget(step, exists) {
  return step.targets.find((name) => exists(name)) ?? null;
}

/**
 * Where the explanation card goes, given the highlighted rectangle and the
 * viewport: to the right of a sidebar item, otherwise below the element,
 * otherwise above it. Clamped to stay on screen.
 * @param {{ top: number, left: number, width: number, height: number } | null} rect
 * @param {{ width: number, height: number }} viewport
 * @param {{ width: number, height: number }} card
 * @returns {{ top: number, left: number, placement: "right" | "below" | "above" | "center" }}
 */
export function placeCard(rect, viewport, card, gap = 14) {
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
  const margin = 12;
  if (!rect) {
    return {
      top: Math.max(margin, (viewport.height - card.height) / 2),
      left: Math.max(margin, (viewport.width - card.width) / 2),
      placement: "center",
    };
  }
  const maxLeft = viewport.width - card.width - margin;
  const maxTop = viewport.height - card.height - margin;
  if (rect.left + rect.width + gap + card.width <= viewport.width - margin) {
    return {
      top: clamp(rect.top + rect.height / 2 - card.height / 2, margin, maxTop),
      left: rect.left + rect.width + gap,
      placement: "right",
    };
  }
  if (rect.top + rect.height + gap + card.height <= viewport.height - margin) {
    return { top: rect.top + rect.height + gap, left: clamp(rect.left, margin, maxLeft), placement: "below" };
  }
  return { top: clamp(rect.top - gap - card.height, margin, maxTop), left: clamp(rect.left, margin, maxLeft), placement: "above" };
}
