import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { startJob } from '../lib/automation/worker.mjs';
import { toolRequired } from './required-tools.mjs';

test('unsubscribing does not abort, and a later subscriber sees the one result', async () => {
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const job = startJob(({ signal, progress }) => {
    progress('started');
    started.resolve();
    return gate.promise.then(() => signal.aborted);
  }, aborted => ({ aborted }));
  const seen = [];
  const unsubscribe = job.subscribe(state => seen.push(state));
  await started.promise;
  assert.equal(seen.at(-1).detail, 'started');
  const beforeDisconnect = seen.length;
  unsubscribe();
  job.subscribe(async () => { throw new Error('broken connection'); });
  gate.resolve();
  const done = await job.done;
  assert.equal(seen.length, beforeDisconnect);
  assert.deepEqual(done, { id: job.id, status: 'completed', result: { aborted: false } });
  const replay = [];
  job.subscribe(state => replay.push(state));
  assert.deepEqual(replay, [done]);
});

test('accepted cancellation blocks the next step even if the current step returns success', async () => {
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  let writes = 0;
  const job = startJob(context => {
    started.resolve(context.signal);
    return gate.promise;
  }, () => writes++);
  const signal = await started.promise;
  gate.resolve('late result');
  assert.equal(job.cancel(), true);
  assert.equal(signal.aborted, true);
  assert.equal(job.cancel(), false);
  assert.deepEqual(await job.done, { id: job.id, status: 'cancelled' });
  assert.equal(writes, 0);
});

test('a cancelled queued job never launches; a commit already started cannot be cancelled', async () => {
  let launches = 0;
  const queued = startJob(() => launches++, () => {});
  queued.cancel();
  assert.equal((await queued.done).status, 'cancelled');
  assert.equal(launches, 0);

  const committing = startJob(() => 'report', () => { throw new Error('write failed'); });
  let cancelled;
  committing.subscribe(({ status }) => {
    if (status === 'finishing') cancelled = committing.cancel();
  });
  assert.equal((await committing.done).status, 'failed');
  assert.equal(cancelled, false);
});

function startWorker(t) {
  const worker = fork(new URL('./helpers/automation-worker-process.mjs', import.meta.url), {
    env: {}, execArgv: [],
  });
  const events = new EventEmitter();
  worker.on('message', ({ type, data }) => events.emit(type, data));
  const exited = once(worker, 'exit');
  t.after(async () => {
    if (worker.connected) worker.disconnect();
    const [code] = await exited;
    assert.equal(code, 0);
  });
  function send(type, id) {
    if (worker.connected) worker.send({ type, id });
  }
  async function next(type) { return (await once(events, type, { signal: t.signal }))[0]; }
  return { events, send, next };
}

test('explicit cancellation stops the running CLI without writing', { timeout: 15000 }, async t => {
  const { send, next } = startWorker(t);
  send('submit');
  const id = await next('accepted');
  send('subscribe', id);
  while ((await next('progress')).detail !== 'cli-started') { /* wait for the child */ }
  send('cancel', id);
  assert.deepEqual(await next('done'), { state: { id, status: 'cancelled' }, launches: 1, writes: 0 });
});

// This loopback fixture has no job state. Only POST starts a job, and closing
// its EventSource disposes just the progress subscription.
function servePage({ send, next, events }) {
  return createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'POST' && url.pathname === '/submit') {
      send('submit');
      res.end(await next('accepted'));
    } else if (url.pathname === '/progress') {
      const id = url.searchParams.get('id');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      const relay = state => res.write(`data: ${JSON.stringify(state)}\n\n`);
      events.on('progress', relay);
      send('subscribe', id);
      res.on('close', () => {
        events.off('progress', relay);
        send('unsubscribe', id);
      });
    } else if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<button>Start</button><output></output><script>
        function watch(id) {
          history.replaceState(null, '', '/?id=' + id);
          const stream = new EventSource('/progress?id=' + id);
          stream.onmessage = event => document.querySelector('output').textContent = event.data;
        }
        const id = new URL(location.href).searchParams.get('id');
        if (id) watch(id);
        document.querySelector('button').onclick = async () =>
          watch(await (await fetch('/submit', { method: 'POST' })).text());
      </script>`);
    } else res.writeHead(404).end();
  });
}

test('Chromium closes after CLI start and reopens the same completed job', { timeout: 45000 }, async t => {
  let browser;
  try {
    browser = await chromium.launch();
  } catch (error) {
    if (toolRequired('browser')) throw error;
    return t.skip('Chromium unavailable');
  }
  const worker = startWorker(t);
  const server = servePage(worker);
  t.after(async () => {
    await browser.close();
    server.closeAllConnections();
    server.close();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.getByRole('button').click();
  await page.locator('output').filter({ hasText: 'cli-started' }).waitFor();
  const url = page.url();
  const id = new URL(url).searchParams.get('id');
  const disconnected = worker.next('unsubscribed');
  await browser.close();
  assert.equal(await disconnected, id);
  worker.send('release', id);
  const completed = { id, status: 'completed', result: { report: 'Evaluated Fixture Engineer', usage: 1 } };
  assert.deepEqual(await worker.next('done'), { state: completed, launches: 1, writes: 1 });

  browser = await chromium.launch();
  const reopened = await browser.newPage();
  await reopened.goto(url);
  const output = reopened.locator('output');
  await output.filter({ hasText: 'completed' }).waitFor();
  assert.deepEqual(JSON.parse(await output.textContent()), completed);
});
