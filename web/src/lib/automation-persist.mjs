import { persistEvaluation } from "./report-persist.mjs";

/**
 * Shared Web/scheduled evaluation sink, after the envelope and run gates.
 * Never build these options from the HTTP body or model output. The trusted
 * coordinator supplies the original, unfiltered posting separately and holds
 * the reservation through this call. It releases the original allocator array
 * in finally, even if the worker stopped before reaching persistence.
 *
 * @param {Parameters<typeof persistEvaluation>[0] & {reservedNum: string, verbatimJd: string}} options
 * @returns {ReturnType<typeof persistEvaluation>}
 */
export async function persistAutomationEvaluation(options) {
  if (typeof options?.reservedNum !== "string") {
    return { ok: false, error: "Automation requires a pre-reserved report number." };
  }
  if (typeof options.verbatimJd !== "string" || !options.verbatimJd.trim()) {
    return { ok: false, error: "The original job description is required for archival." };
  }
  if (typeof options.markdown !== "string" || !/^#[ \t]+\S/m.test(options.markdown)) {
    return { ok: false, error: "The report has no markdown title — the output is incomplete." };
  }
  return persistEvaluation(options);
}
