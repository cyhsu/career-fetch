/**
 * Offline automation rehearsal. The scenario is data, not a choice of command,
 * URL or workspace. runRehearsal() owns cleanup and returns a JSON-safe snapshot;
 * createRehearsal() exposes the same fixtures for stepwise tests (close in finally).
 */
import childProcess from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, get } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { Socket } from 'node:net';
import { basename, join, resolve } from 'node:path';
import { isMainModule } from '../is-main-module.mjs';

const POSTING = '/jobs/1';
const JD = 'Build and test offline tools for the fictional Rehearsal Works team.';
const SITE = { open: [200, JD], closed: [410, 'Position closed'], unavailable: [503, 'Try later'] };
const REPLIES = ['ok', 'rate-limit', 'timeout', 'incomplete'];
const INTERRUPT_EXIT = { 'before-report': 80, 'after-report': 81, 'after-merge': 82 };
const FORBIDDEN_EXIT = 90;
const TIMEOUT_MS = 30_000;
const PREFIX = '.automation-rehearsal-';
const CODE = resolve(import.meta.dirname, '../..');

function worker(root, message) {
  // Like the batch-runner fixture, use an actual process and a private tree.
  // Never look up a CLI on PATH or pass through NODE_OPTIONS or profile overrides.
  // The tracker needs fsync, which Node 26 disables under --permission.
  const execArgv = message.kind === 'cli' ? ['--permission', `--allow-fs-read=${join(CODE, 'lib')}`] : [];
  const child = childProcess.fork(import.meta.filename, [], {
    cwd: root, execArgv, silent: true, timeout: 15_000,
    env: {
      CAREER_OPS_ROOT: root, HOME: root, USERPROFILE: root, PATH: '', TZ: 'UTC',
      TMPDIR: root, TMP: root, TEMP: root,
    },
  });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const done = once(child, 'close');
  child.send(message);
  return done.then(([code, signal]) => {
    if (signal) throw new Error(`Rehearsal worker stopped unexpectedly: ${signal}`);
    if (code === FORBIDDEN_EXIT) throw new Error('Rehearsal worker attempted network or process access');
    return { code, stdout, stderr };
  });
}

function fakeCli({ reply, jd }) {
  if (reply === 'rate-limit') {
    console.error('Error: 429 Too Many Requests');
    process.exitCode = 1;
  } else if (reply === 'timeout') {
    // Virtual deadline: the parent advances its clock rather than sleeping.
    process.exitCode = 124;
  } else {
    const result = JSON.stringify({ company: 'Rehearsal Works', role: 'Test Engineer', score: '4.5/5', jd });
    process.stdout.write(reply === 'incomplete' ? result.slice(0, -1) : result);
  }
}

async function persist({ evaluation, today, interruptAt }) {
  // Import after isolation. Some core modules resolve user paths at import time.
  const { getDataRoot, resolveTrackerPathForWrite } = await import('../../path-resolver.mjs');
  const { reserveReportNumbers, formatReportNumber, releaseReportNumbers } = await import('../../reserve-report-num.mjs');
  const { writeEvaluationArtifacts } = await import('../../persist-evaluation-report.mjs');
  const { mergeTracker } = await import('../../merge-tracker.mjs');
  const dataRoot = getDataRoot();
  const appsFile = resolveTrackerPathForWrite(dataRoot);
  // The default also consults batch-state.tsv in the *checkout*.
  const batchStateFile = join(dataRoot, 'batch', 'batch-state.tsv');
  const options = { rootDir: dataRoot, trackerPath: appsFile, batchStateFile };
  const reservation = await reserveReportNumbers(1, options);
  const checkpoint = point => {
    if (interruptAt === point) process.exit(INTERRUPT_EXIT[point]);
  };
  try {
    const num = formatReportNumber(reservation[0]);
    const { company, role, score, jd } = evaluation;
    // The .invalid identifier is never fetched. The ephemeral port is transport only.
    const url = `https://rehearsal.invalid${POSTING}`;
    const markdown = [
      `# Evaluation: ${company} — ${role}`, '', `**Date:** ${today}`, `**Score:** ${score}`,
      `**URL:** ${url}`, '**PDF:** ❌', '**Legitimacy:** Proceed with Caution', '',
      '## Machine Summary', '```yaml', `company: ${company}`, `role: ${role}`,
      `score: ${score.slice(0, -2)}`, '```', '', '## Job Description (archived verbatim)', '', jd, '',
    ].join('\n');
    checkpoint('before-report');
    const written = writeEvaluationArtifacts(dataRoot, {
      num, today, company, role, score, url, markdown, notes: 'Offline rehearsal',
      reportFile: `${num}-rehearsal-works-${today}.md`,
    });
    if (!written.ok) throw new Error(written.error);
    checkpoint('after-report');
    const code = await mergeTracker({ appsFile, dataRoot, batchStateFile });
    if (code !== 0) throw new Error(`Rehearsal merge failed (${code})`);
    checkpoint('after-merge');
  } finally {
    await releaseReportNumbers(reservation, options);
  }
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`Usage: node lib/automation/rehearsal.mjs --help
Internal IPC worker. Import runRehearsal(scenario) to run an offline rehearsal.`);
  } else if (process.send) {
    startWorker();
  }
}

function startWorker() {
  // Tripwires live only in the disposable child, before importing core code.
  // Even a caller that catches the error must not turn a forbidden attempt green.
  const forbidden = () => process.exit(FORBIDDEN_EXIT);
  Socket.prototype.connect = globalThis.fetch = forbidden;
  for (const method of ['spawn', 'spawnSync', 'fork', 'exec', 'execSync', 'execFile', 'execFileSync']) {
    childProcess[method] = forbidden;
  }
  syncBuiltinESMExports();
  process.once('message', async message => {
    process.disconnect();
    if (process.cwd() !== process.env.CAREER_OPS_ROOT || !basename(process.cwd()).startsWith(PREFIX)) {
      throw new Error('Refusing to run outside an isolated rehearsal');
    }
    if (message.kind === 'cli') fakeCli(message);
    else if (message.kind === 'persist') await persist(message);
    else throw new Error('Invalid rehearsal worker');
  });
}

function snapshot(root) {
  function files(dir, suffix) {
    if (!existsSync(dir)) return [];
    // A crashed worker leaves a *-RESERVED.md sentinel, not a published report.
    return readdirSync(dir).filter(name => name.endsWith(suffix) && !name.endsWith('-RESERVED.md')).sort()
      .map(name => ({ name, text: readFileSync(join(dir, name), 'utf8') }));
  }
  const additions = join(root, 'batch', 'tracker-additions');
  const tracker = join(root, 'data', 'applications.md');
  return {
    reports: files(join(root, 'reports'), '.md'),
    pending: files(additions, '.tsv'), merged: files(join(additions, 'merged'), '.tsv'),
    tracker: existsSync(tracker) ? readFileSync(tracker, 'utf8') : null,
  };
}

function checkTime(ms) {
  if (!Number.isSafeInteger(ms) || ms < Date.UTC(2000, 0) || ms >= Date.UTC(2100, 0)) {
    throw new RangeError('Rehearsal clock must be in 2000–2099 (UTC milliseconds)');
  }
  return ms;
}

/**
 * replies[n-1] scripts call n; exhaustion never falls through to a live agent.
 * @param {{replies?: ('ok'|'rate-limit'|'timeout'|'incomplete')[], startMs?: number,
 *   site?: 'open'|'closed'|'unavailable', interruptAt?: 'before-report'|'after-report'|'after-merge'|null}} [scenario]
 */
export async function createRehearsal(scenario = {}) {
  if (!scenario || typeof scenario !== 'object' || Array.isArray(scenario)) throw new TypeError('Invalid rehearsal scenario');
  const { replies = ['ok'], startMs = Date.UTC(2026, 0, 1), site = 'open', interruptAt = null, ...other } = scenario;
  const script = Array.isArray(replies) ? [...replies] : [];
  if (Object.keys(other).length || !script.length || !script.every(r => REPLIES.includes(r)) ||
      (interruptAt !== null && (typeof interruptAt !== 'string' || !Object.hasOwn(INTERRUPT_EXIT, interruptAt)))) {
    throw new TypeError('Invalid rehearsal scenario');
  }
  let time = checkTime(startMs);
  const clock = {
    now: () => time,
    advance(ms) {
      if (!Number.isSafeInteger(ms) || ms < 0) throw new RangeError('Invalid clock advance');
      time = checkTime(time + ms);
      return time;
    },
  };
  let state;
  function setSite(value) {
    if (typeof value !== 'string' || !Object.hasOwn(SITE, value)) throw new TypeError('Invalid rehearsal site');
    state = value;
  }
  setSite(site);
  const root = resolve(`${PREFIX}${randomUUID()}`);
  mkdirSync(root, { mode: 0o700 });
  const server = createServer((req, res) => {
    const [code, body] = req.method === 'GET' && req.url === POSTING ? SITE[state] : [404, 'Not found'];
    res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }).end(body);
  });
  async function close() {
    if (server.listening) {
      const done = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await done;
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  } catch (error) {
    await close();
    throw error;
  }
  const url = `http://127.0.0.1:${server.address().port}${POSTING}`;
  async function readPosting(target = url) {
    if (target !== url || !server.listening) throw new Error('Only the active rehearsal posting is allowed');
    // No DNS, proxy, redirects, credentials, or caller-supplied transport options.
    const [res] = await once(get(url, { agent: false }), 'response');
    let body = '';
    for await (const chunk of res.setEncoding('utf8')) body += chunk;
    return { status: res.statusCode, body };
  }
  const calls = [];
  async function invoke() {
    const { status, body } = await readPosting();
    if (status !== 200) return { outcome: status === 410 ? 'closed' : 'unavailable' };
    if (!script.length) throw new Error('No scripted rehearsal call available');
    const reply = script.shift();
    const call = { number: calls.length + 1, at: clock.now() };
    calls.push(call);
    const { code, stdout, stderr } = await worker(root, { kind: 'cli', reply, jd: body });
    let evaluation;
    if (code === 1 && stderr.includes('429 Too Many Requests')) call.outcome = 'rate-limit';
    else if (code === 124) {
      clock.advance(TIMEOUT_MS);
      call.outcome = 'timeout';
    } else if (code === 0) {
      try { evaluation = JSON.parse(stdout); } catch { evaluation = null; }
      if (evaluation?.company && evaluation.role && evaluation.score && evaluation.jd === body) call.outcome = 'ok';
      else {
        call.outcome = 'incomplete';
        evaluation = undefined;
      }
    } else throw new Error(`Fake CLI failed (${code}): ${stderr}`);
    return { ...call, evaluation };
  }
  async function run() {
    if (!script.length) throw new Error('No scripted rehearsal call available');
    let status;
    while (script.length) {
      const call = await invoke();
      status = call.outcome;
      if (status === 'closed' || status === 'unavailable') break;
      if (status !== 'ok') continue;
      const today = new Date(clock.now()).toISOString().slice(0, 10);
      const { code, stderr } = await worker(root, { kind: 'persist', evaluation: call.evaluation, today, interruptAt });
      if (interruptAt && code === INTERRUPT_EXIT[interruptAt]) status = interruptAt;
      else if (code !== 0 || interruptAt) throw new Error(`Rehearsal persistence failed (${code}): ${stderr}`);
      break;
    }
    const artifacts = snapshot(root);
    if (status === 'ok' && (!artifacts.tracker || artifacts.pending.length || !artifacts.merged.length)) {
      throw new Error('Rehearsal merge left incomplete artifacts');
    }
    return { status, calls: structuredClone(calls), artifacts };
  }
  return { root, url, setSite, readPosting, clock, invoke, run, close };
}

/** Play a serializable scenario through its first complete response. Never retain the working tree. */
export async function runRehearsal(scenario) {
  const fixture = await createRehearsal(scenario);
  try { return await fixture.run(); } finally { await fixture.close(); }
}
