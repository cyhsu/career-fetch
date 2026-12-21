import { questionShape, reusableQuestion, validReusableAnswer } from "./reusable-question.mjs";

function instant(value) {
  if (typeof value !== "string") return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
}

function compatibleField(item, grant) {
  const { options = null, maxLength = null } = item;
  if (maxLength !== (grant.maxLength ?? null) || (maxLength !== null &&
      (!Number.isSafeInteger(maxLength) || maxLength < grant.answer.length))) return false;
  if (!options) return options === null && grant.options == null;
  return Array.isArray(options) && Array.isArray(grant.options) && options.length <= 500 &&
    options.length === grant.options.length && options.includes(grant.answer) &&
    new Set(options).size === options.length &&
    options.every((v, i) => reusableQuestion(v) && v === grant.options[i]);
}

function sameShape(a, b) {
  return !!a && !!b && Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(([k, v]) => v === b[k]);
}

function languageFits(question, grant, shape) {
  const zh = /[\u4e00-\u9fff]/;
  if (zh.test(question) === zh.test(grant.question)) return true;
  // No translation, date inference or unit conversion between languages.
  if (shape.type === "start-date" && !shape.boundary) return /^\d{4}-\d{2}-\d{2}$/.test(grant.answer);
  return (shape.type === "years-specific" || (shape.type === "notice" && shape.unit) ||
    (shape.type === "office-weekly" && shape.days === null)) && /^\d+(?:\.\d+)?$/.test(grant.answer);
}

function profileConflict(shape, answer, profile) {
  const text = String(answer).trim().toLowerCase();
  const differs = value => value != null && String(value).trim() !== "" &&
    String(value).trim().toLowerCase() !== text;
  for (const [label, value] of Object.entries(profile.apply?.answers ?? {})) {
    if (differs(value) && sameShape(shape, questionShape(label))) return true;
  }
  switch (shape.type) {
    case "start-date":
      return [profile.start_date, profile.availability?.start_date].some(differs);
    case "notice": {
      const days = profile.cover_letter?.notice_period_days;
      // The profile is in calendar days. Do not assume a length for a month.
      if (days == null) return false;
      if (shape.unit === "weeks") return Number(text) * 7 !== days;
      if (shape.unit === "days") return Number(text) !== days;
      return shape.unit !== null || !/^\d+\s*(?:days?|天)$/.test(text) || Number.parseInt(text, 10) !== days;
    }
    case "relocation": {
      const willing = profile.location?.willing_to_relocate;
      if (willing == null) return false;
      if (shape.negative || typeof willing !== "boolean") return true;
      return !(willing ? /^(?:yes|是|願意)$/ : /^(?:no|否|不願意)$/).test(text);
    }
    case "office-weekly":
      return differs(profile.location?.onsite_availability);
    default:
      // Total years of experience is not a technology-specific answer.
      return false;
  }
}

/**
 * T06 calls this for new occurrences only; it owns the job/batch boundary,
 * selection, revocation and ambiguity between grants. Only literal true may
 * prefill. Supply the trusted current profile, never form-provided metadata.
 * @returns {boolean | "conflict"}
 */
export function matchQuestion(item, grant, { profile = {}, now = Date.now() } = {}) {
  if (!item || grant?.scope !== "future" || grant.source !== "candidate" || grant.revoked_at !== null ||
      !Number.isFinite(now) || !(instant(grant.confirmed_at) <= now && now < instant(grant.expires_at)) ||
      (item.batch_id != null && item.batch_id === grant.batch_id) || !profile || typeof profile !== "object" ||
      Array.isArray(profile)) return false;
  const question = reusableQuestion(item.question);
  if (!question || (item.canonical !== undefined && item.canonical !== question) ||
      !validReusableAnswer(question, grant.answer) || !compatibleField(item, grant)) return false;
  const shape = questionShape(question);
  if (!sameShape(shape, questionShape(grant.question)) || !languageFits(question, grant, shape)) return false;
  return profileConflict(shape, grant.answer, profile) ? "conflict" : true;
}
