import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { toolRequired } from './required-tools.mjs';

function offer(id) {
  const company = `Rehearsal Works ${id}`;
  const jd = `Build and test fictional release automation with the engineering team at ${company}.`;
  return { url: `https://fixture.invalid/jobs/${id}`, company, title: 'Engineer', verbatimJd: jd, cleanJd: jd };
}

async function clients(t, browser, submit) {
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/') return res.end('<!doctype html><title>Slot test</title>');
    if (req.method !== 'POST' || !['/1', '/2'].includes(req.url)) return res.writeHead(404).end();
    const result = await submit({ source: 'manual', billing: 'metered', offer: offer(req.url.slice(1)) });
    res.end(JSON.stringify(result));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return Promise.all([1, 2].map(async id => {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    await context.route('**/*', route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    await page.goto(origin);
    return () => page.evaluate(async id => (await fetch(`/${id}`, { method: 'POST' })).json(), id);
  }));
}

for (const [slots, daily_cap, denial] of [[1, 3, 'no_slot'], [3, 1, 'daily_limit']]) {
  test(`T03: two Chromium clients and a scheduled evaluation contend for ${denial}`, {
    timeout: 45_000,
  }, async t => {
    if (!existsSync(new URL('../web/src/', import.meta.url))) return t.skip('web/ is not present in this checkout');
    const { authorizeSchedule, configureBudget, readBudget } = await import('../lib/automation/budget.mjs');
    const { listJobs, readJob } = await import('../lib/automation/state.mjs');
    const { runScheduledAutomation } = await import('../web/scripts/automation-schedule.mjs');
    const { runOffer } = await import('../web/scripts/automation-worker.mjs');
    const dataRoot = resolve(`.automation-rehearsal-${randomUUID()}`);
    const file = name => join(dataRoot, name);
    mkdirSync(dataRoot, { mode: 0o700 });
    const saved = process.env;
    const browserRequired = toolRequired('browser');
    let browser;
    t.after(async () => {
      await browser?.close();
      process.env = saved;
      rmSync(dataRoot, { recursive: true, force: true });
    });
    process.env = {
      HOME: dataRoot, USERPROFILE: dataRoot, TMPDIR: dataRoot, TEMP: dataRoot, TMP: dataRoot,
      CAREER_OPS_ROOT: dataRoot, CAREER_OPS_BATCH_STATE: file('batch/batch-state.tsv'),
    };
    try {
      browser = await chromium.launch();
    } catch (error) {
      if (browserRequired) throw error;
      return t.skip('Chromium unavailable');
    }
    mkdirSync(file('config'));
    mkdirSync(file('modes'));
    writeFileSync(file('config/profile.yml'), 'target_roles:\n  primary: [Engineer]\n');
    writeFileSync(file('modes/_profile.md'), 'Target test engineering.');
    writeFileSync(file('resume.md'), 'Tested fictional release tooling.');
    writeFileSync(file('hold'), '');
    await configureBudget({ dataRoot, slots, daily_cap });
    await authorizeSchedule({
      dataRoot, schedule_id: 'night', steps: ['evaluate'], accept_costs: true, round_cap: 1,
    });
    const budget = () => readBudget({ dataRoot });
    const launches = () => readFileSync(file('launches'), 'utf8').trim().split('\n');
    const cli = join(import.meta.dirname, 'helpers/automation-pipeline-cli.mjs');
    const gate = Promise.withResolvers();
    let entrants = 0, denied = 0, held;
    async function submit(request) {
      // Start all three advisory preflights together. Only the real worker's
      // claim.dispatch can win; keep its CLI alive until both denials return.
      if (++entrants === 3) gate.resolve();
      await gate.promise;
      const result = await runOffer({
        ...request, dataRoot, binPath: cli,
        spawnCli: (bin, args, options) => spawn(process.execPath, [bin, ...args], options),
      });
      if (result.reason === denial && ++denied === 2) {
        held = budget();
        rmSync(file('hold'));
      }
      return result;
    }
    const pages = await clients(t, browser, submit);
    const scheduled = offer(3);
    const [a, b, summary] = await Promise.all([
      ...pages.map(post => post()),
      runScheduledAutomation({
        dataRoot, job: { id: 'night', engine: 'search' }, roundId: 'round-1', rolesFound: 1,
        receipt: { saved: true, postingsKept: 1, offers: [scheduled] },
        isCurrent: () => true, assertReady: () => cli,
      }, {
        selectOffers: () => ({ selected: [scheduled], blocked: [], deferred: [] }),
        readPlanUsage: () => ({ rows: [{ percent: 5 }] }), runOffer: submit, runCv: null,
      }),
    ]);
    const results = [a, b];
    assert.equal(results.filter(r => r.ok).length + summary.completed, 1);
    assert.equal(results.filter(r => r.reason === denial).length + (summary.reasons[denial] ?? 0), 2);
    assert.equal(held.active, 1);
    assert.equal(held.used, 1);
    assert.deepEqual(launches(), ['evaluate']);
    assert.equal(budget().active, 0);
    assert.equal(budget().calls[0].status, 'done');
    assert.equal(budget().calls[0].source, summary.completed ? 'scheduled' : 'manual');
    const queued = listJobs({ dataRoot }).filter(job => job.step === 'evaluate' && job.status === 'queued');
    assert.equal(queued.length, 2);
    assert.ok(queued.every(job => !job.model_pending && job.attempts[0].model === false));

    const index = results.findIndex(r => r.reason === denial);
    const retry = pages[index];
    const { job_id, reportN } = results[index];
    if (denial === 'daily_limit') {
      assert.equal((await retry()).reason, denial, 'child exit must not refund a call');
      assert.deepEqual(launches(), ['evaluate']);
      await configureBudget({ dataRoot, daily_cap: 2 });
    }
    const resumed = await retry();
    assert.equal(resumed.reason, 'completed');
    assert.equal(resumed.job_id, job_id);
    assert.equal(resumed.reportN, reportN);
    assert.ok(readJob({ dataRoot, job_id }).verified.track);
    assert.deepEqual(launches(), ['evaluate', 'evaluate']);
    assert.equal(budget().used, 2);
    assert.equal(budget().active, 0);
  });
}
