import assert from "node:assert/strict";
import { join } from "node:path";
import { readOverview } from "../../../lib/automation/overview.mjs";
import { continueManual } from "../../scripts/automation-continue.mjs";

export function manualFixture({ dataRoot, cvServices }, offer) {
  const row = () => readOverview({ dataRoot }).jobs[0];
  const command = () => {
    const { job_id, revision, version, continuation: action } = row();
    return { job_id, revision, version, action, ...(action === "continue_cv" ? { accept_costs: true } : { confirm_reopen: true }) };
  };
  const probes = [];
  const services = {
    cvServices,
    spawnDoctor() {
      probes.push("doctor");
      return { status: 0, stdout: JSON.stringify({ data_root: dataRoot, onboardingNeeded: false,
        missing: [], unpersonalized: [] }) };
    },
    spawnCli() {
      probes.push("auth");
      return { status: 0, stdout: '{"loggedIn":true}' };
    },
    usage() {
      probes.push("usage");
      return { rows: [{ percent: 2 }] };
    },
    verify(posting) {
      probes.push("employer");
      assert.deepEqual([posting.url, posting.title, posting.company, posting.jd],
        [offer.url, offer.title, offer.company, offer.verbatimJd]);
      return { verdict: "employer_url", employerUrl: posting.url, live: "open", sameRole: true, jd: posting.jd };
    },
  };
  const run = (request = command(), extra = {}) => continueManual({
    dataRoot, resolveClaude: () => join(dataRoot, "synthetic-claude"),
  }, request, { ...services, ...extra });
  return { run, row, command, probes, services };
}
