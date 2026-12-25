import { spawn, spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readPlanUsage } from "./claude-plan-usage.mjs";
import { prepareCliLaunch } from "./cli-launch.mjs";
import { resolveRootScript } from "./core/code-root.mjs";
import { coreProfileEnv } from "./core/profile-path.mjs";

const json = (body, status) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const refuse = (error, status = 409) => json({ error }, status);
const unknown = () => refuse("Could not confirm the background evaluation. Check Automation before retrying.", 503);

function load(codeRoot, name) {
  const url = pathToFileURL(resolveRootScript(codeRoot, name)).href;
  return import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url);
}

export async function matchingInboxRows(codeRoot, inbox, input) {
  if (!inbox.length || /^local:/i.test(input)) return [];
  const { employerUrlKey } = await load(codeRoot, "lib/automation/recovery");
  const key = employerUrlKey(input);
  return key ? inbox.filter(row => employerUrlKey(row.url) === key) : [];
}

// Join only this posting's scanner artifacts. Pipeline pay is annualized text;
// scan history carries structured employment and workplace data, not pay.
export async function inboxOffer(codeRoot, dataRoot, row, scannerKey) {
  const [
    { employerUrlKey, digest }, { resolveInsideProject }, { forEachScanHistoryLine, parseScanHistoryLine, scanHistoryCell },
    { parseAnnualCompensation, compensationCurrency }, { normalizeLocation },
  ] = await Promise.all([
    load(codeRoot, "lib/automation/recovery"), load(codeRoot, "apply-scope"), load(codeRoot, "lib/scan-history-columns"),
    load(codeRoot, "providers/_salary-text"), load(codeRoot, "lib/location-normalize"),
  ]);
  const { url, company, role: title, compensation } = row;
  const key = employerUrlKey(url);
  const file = resolveInsideProject(dataRoot, process.env.CAREER_OPS_SCAN_HISTORY || "data/scan-history.tsv");
  let history;
  forEachScanHistoryLine(file, line => {
    if (scanHistoryCell(line, "status") !== "added") return;
    const candidate = employerUrlKey(scanHistoryCell(line, "url"));
    if (!candidate || (scannerKey ? digest(candidate) !== scannerKey : candidate !== key)) return;
    history = parseScanHistoryLine(line);
  });
  const location = row.location || history?.location;
  const bounds = parseAnnualCompensation(compensation);
  const postedAt = [row.postedAt, history?.posted_at, history?.first_seen].find(day => /^\d{4}-\d{2}-\d{2}$/.test(day));
  return {
    url, company, title, location, firstSeen: history?.first_seen, postedAt,
    workplaceType: history?.work_mode || normalizeLocation(location).workMode,
    employmentType: history?.employment_type,
    salary: bounds ? { min: bounds.min, max: bounds.max, currency: compensationCurrency(compensation) } : undefined,
  };
}

// The first event acknowledges a durable claim, not a successful evaluation.
// After that T01 owns progress and cancellation, including across server restarts.
function launch(codeRoot, env, payload) {
  const stdin = JSON.stringify(payload);
  if (stdin.length > 2_000_000) return refuse("The verified posting exceeds the worker input limit.", 422);
  const script = resolveRootScript(codeRoot, "web/scripts/automation-worker");
  const child = spawn(process.execPath, [script], {
    cwd: codeRoot, env, detached: true, windowsHide: true, shell: false, stdio: ["pipe", "pipe", "ignore"],
  });
  return new Promise(resolve => {
    let settled = false;
    const finish = response => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.destroy();
      child.unref();
      resolve(response);
    };
    const failed = () => { if (!settled) finish(unknown()); };
    const timer = setTimeout(failed, 90_000);
    child.once("error", failed);
    child.once("close", failed);
    child.stdin.once("error", failed);
    child.stdout.once("error", failed);
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      buffer += chunk;
      if (buffer.length > 8192) return failed();
      const end = buffer.indexOf("\n");
      if (end < 0) return;
      try {
        const { type, ok, job_id, reportN, reason } = JSON.parse(buffer.slice(0, end));
        if (type === "result" && ok === false && reason !== "busy") {
          const code = typeof reason === "string" && /^[a-z_]{1,60}$/.test(reason) ? reason : "unconfirmed";
          return finish(refuse(`Background evaluation stopped: ${code}. Check Automation before retrying.`));
        }
        if ((type !== "started" && !(type === "result" && (ok === true || reason === "busy")))
            || typeof job_id !== "string" || !/^[a-f0-9]{64}$/.test(job_id)
            || !Number.isSafeInteger(reportN) || reportN < 1) return failed();
        finish(json({ job_id, reportN }, 202));
      } catch { failed(); }
    });
    child.stdin.end(stdin);
  });
}

/** Server-selected inbox rows only. No request signal, executable, JD, billing,
 * reservation, schedule grant or verification result comes from the browser. */
export async function queueInboxEvaluation({ codeRoot, root, binPath, rows, evaluationSections }) {
  const [row] = rows;
  if (rows.length !== 1 || !row.company?.trim() || !row.role?.trim() || !/^https:\/\//i.test(row.url)) {
    return refuse("Select one HTTPS inbox posting with a known employer and role.");
  }
  if (!path.isAbsolute(binPath)) return refuse("Configure an absolute Claude CLI path.");
  const billing = process.env.CAREER_OPS_AUTOMATION_BILLING ?? "subscription";
  if (!["subscription", "metered"].includes(billing)) return refuse("Unknown automation billing mode.");
  try {
    const { scheduledPreflight, paidPreflight } = await load(codeRoot, "lib/automation/preflight");
    const env = { ...coreProfileEnv(root), CAREER_OPS_ROOT: root,
      PATH: [path.dirname(binPath), process.env.PATH].filter(Boolean).join(path.delimiter) };
    let dataRoot;
    try {
      const check = scheduledPreflight({
        spawnDoctor: (command, args, options) => spawnSync(command, args, { ...options, env, windowsHide: true }),
      });
      if (check.warning) return refuse(check.warning);
      dataRoot = realpathSync(check.dataRoot);
      if (dataRoot !== realpathSync(root)) return refuse("Doctor and Web disagree about the data root.");
      paidPreflight({
        spawnCli: (_, args, options) => {
          const { command, args: argv } = prepareCliLaunch(binPath, args);
          return spawnSync(command, argv, { ...options, env, shell: false, windowsHide: true });
        },
      });
    } catch (error) {
      return refuse(error instanceof Error ? error.message : "Automation preflight failed.");
    }

    const { selectOffers } = await load(codeRoot, "lib/automation/admission");
    const offer = await inboxOffer(codeRoot, dataRoot, row);
    const { selected, blocked } = await selectOffers({
      dataRoot, offers: [offer], limit: 1, roundId: "web-inbox",
    });
    if (selected.length !== 1) {
      const reason = blocked[0]?.reason ?? "unconfirmed";
      return refuse(`Posting not admitted: ${reason}. ${blocked[0]?.detail ?? "Check the employer posting."}`, 422);
    }
    // Never infer metered billing from an unavailable subscription probe.
    const planUsage = billing === "subscription" ? await readPlanUsage({ candidates: [binPath] }) : undefined;
    if (billing === "subscription" && !planUsage?.rows?.length) {
      return refuse("Claude plan usage unavailable. Check your subscription or configure metered billing on the server.");
    }
    return await launch(codeRoot, env, {
      source: "manual", offer: selected[0], billing, planUsage, postedAt: offer.postedAt, evaluationSections,
    });
  } catch {
    return unknown();
  }
}
