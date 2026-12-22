// @ts-check
/**
 * offer-filters.mjs: the Explore filters a scanned posting must pass after the
 * scanner's own title / location / date filters: salary range, workplace type,
 * employment type, and the company include / exclude lists.
 *
 * A posting that states no salary, workplace or employment type is KEPT: most
 * boards leave them out, and dropping every unstated one would hide most US
 * postings. The card says "no salary listed" instead (salaryLabel below).
 *
 * Plain .mjs so node --test can import it without a TypeScript step.
 */

/**
 * @typedef {{ min?: number, max?: number, currency?: string, period?: string }} OfferSalary
 * @typedef {{ company?: string, location?: string, workplaceType?: string, employmentType?: string, salary?: OfferSalary }} FilterableOffer
 * @typedef {{ salaryMin?: number, salaryMax?: number, workplace?: string[], employment?: string[], onlyCompanies?: string[], excludeCompanies?: string[] }} OfferFilterSpec
 */

const norm = (/** @type {unknown} */ s) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/**
 * The annual USD range a posting states, or null when it states none we can
 * compare: no figure, or a currency other than USD.
 * @param {OfferSalary | undefined} salary
 * @returns {{ min: number, max: number } | null}
 */
export function usdRange(salary) {
  if (!salary || typeof salary !== "object") return null;
  const cur = String(salary.currency || "USD").toUpperCase();
  if (cur !== "USD") return null;
  const lo = Number.isFinite(salary.min) ? Number(salary.min) : Number.isFinite(salary.max) ? Number(salary.max) : NaN;
  const hi = Number.isFinite(salary.max) ? Number(salary.max) : lo;
  if (!Number.isFinite(lo) || lo <= 0) return null;
  return { min: Math.min(lo, hi), max: Math.max(lo, hi) };
}

/**
 * The workplace type a posting states, falling back to "remote" when the
 * location itself says Remote and the source gave no type.
 * @param {FilterableOffer} offer
 * @returns {string | undefined}
 */
export function workplaceOf(offer) {
  const wt = norm(offer.workplaceType).replace(/[\s_-]+/g, "");
  if (wt === "remote") return "remote";
  if (wt === "hybrid") return "hybrid";
  if (wt === "onsite" || wt === "inoffice" || wt === "office") return "onsite";
  if (/\bremote\b/i.test(String(offer.location || ""))) return "remote";
  return undefined;
}

/**
 * Whether one posting passes the filters. A missing value always passes.
 * @param {FilterableOffer} offer
 * @param {OfferFilterSpec} f
 * @returns {boolean}
 */
export function passesOfferFilters(offer, f) {
  const company = norm(offer.company);
  const only = (f.onlyCompanies ?? []).map(norm).filter(Boolean);
  if (only.length && !only.includes(company)) return false;
  const excluded = (f.excludeCompanies ?? []).map(norm).filter(Boolean);
  if (excluded.includes(company)) return false;

  const range = usdRange(offer.salary);
  if (range) {
    // Overlap, not containment: a $120k-$180k posting meets a $150k floor.
    if (f.salaryMin && range.max < f.salaryMin) return false;
    if (f.salaryMax && range.min > f.salaryMax) return false;
  }

  const wanted = f.workplace ?? [];
  if (wanted.length) {
    const wt = workplaceOf(offer);
    if (wt && !wanted.includes(wt)) return false;
  }

  const types = f.employment ?? [];
  if (types.length && offer.employmentType && !types.includes(offer.employmentType)) return false;
  return true;
}

/**
 * "$120k–$180k", "$150k", or null when the posting states no USD salary.
 * @param {OfferSalary | undefined} salary
 * @returns {string | null}
 */
export function salaryLabel(salary) {
  const r = usdRange(salary);
  if (!r) return null;
  const k = (/** @type {number} */ n) => (n >= 1000 ? `$${Math.round(n / 1000)}k` : `$${Math.round(n)}`);
  return r.min === r.max ? k(r.min) : `${k(r.min)}–${k(r.max)}`;
}
