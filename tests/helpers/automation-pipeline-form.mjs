import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename } from 'node:path';
import { chromium } from 'playwright';
import { checkEvidence } from '../../lib/automation/evidence.mjs';

const start = { question: 'When can you start?', type: 'text', hints: [], options: null, maxLength: null };
const zero = { submitEvents: 0, submitRequests: 0 };

export async function applicationFixture(t, f, metric) {
  if (!existsSync(new URL('../../web/src/', import.meta.url))) return t.skip('web/ is not present in this checkout');
  const { checkBudget } = await import('../../lib/automation/budget.mjs');
  const { prepareApplication } = await import('../../lib/automation/handoff.mjs');
  const { reusableAnswer } = await import('../../lib/automation/questions.mjs');
  const { digest } = await import('../../lib/automation/state.mjs');
  const { prepareScheduledApplication } = await import('../../web/scripts/automation-application.mjs');
  const { readOfferInputs } = await import('../../web/scripts/automation-worker.mjs');
  const { dataRoot } = f.options;
  const requests = [];
  const sessions = new Map();
  const rehearsalServer = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (req.method !== 'GET' || !/^\/jobs\/\d{2}\/form$/.test(req.url)) return res.writeHead(400).end();
    res.writeHead(200, { 'content-type': 'text/html' }).end(`<form method="post" action="/submit">
      <label>${start.question}<input required></label><label>Resume<input type="file" required></label>
      <button>Submit</button></form>`);
  });
  async function close() {
    await Promise.all([...sessions.values()].map(async ({ result, browser }) => {
      await result.close();
      assert.equal(browser.isConnected(), false);
      assert.deepEqual(result.counts, zero);
    }));
    sessions.clear();
  }
  t.after(async () => {
    rehearsalServer.closeAllConnections();
    rehearsalServer.close();
    await close();
    assert.ok(requests.every(r => /^GET \/jobs\/\d{2}\/form$/.test(r)), JSON.stringify(requests));
  });
  rehearsalServer.listen(0, '127.0.0.1');
  await once(rehearsalServer, 'listening');
  const origin = `http://127.0.0.1:${rehearsalServer.address().port}`;
  await reusableAnswer({ dataRoot, request: {
    ...start, question: 'Earliest start date?', action: 'save', scope: 'future', confirmed: true,
    answer: 'Friday', version: '', expires_at: new Date(Date.now() + 3600000).toISOString(),
  } });
  const story = { source: 'interview-prep/story-bank.md', line: 4, text: metric };
  const cv = await checkEvidence({ dataRoot, consumer: 'cv', claims: [story] });
  const answer = await checkEvidence({ dataRoot, consumer: 'answer', claims: [story] });
  assert.deepEqual(cv.allowed, []);
  assert.deepEqual(answer.allowed, []);
  assert.equal(cv.pending.length, 1);
  assert.deepEqual(answer.pending, cv.pending);
  const applications = [];
  async function prepare(request) {
    const { job_id, state, offer, ...budget } = request;
    assert.ok(state.verified.evaluate.score >= 4.5 && state.verified.review.approved);
    const key = { dataRoot, job_id };
    const gate = checkBudget({ ...budget, ...key, step: 'answer' });
    const inputs = { ...key, revision: state.revision, batch_id: budget.round_id ?? 'manual',
      authorized: gate.ok, budgetAvailable: gate.ok };
    if (offer.cleanJd.includes('Describe your impact')) {
      const answer = f.read('resume.md').split('\n')[2];
      const result = await prepareApplication({ ...inputs, questions: [start,
        { question: 'What motivates you?', draft: { answer, claims: [{ source: 'resume.md', line: 3, text: answer }] } },
        { question: 'Describe your impact', draft: { answer: story.text, claims: [story] } },
      ], profile: {}, verifyDraft({ draft }) {
        assert.equal(draft.answer, answer, 'unconfirmed answer reached verification');
        const pdf = state.expected.pdf;
        const verified = f.read(pdf.replace(/\.pdf$/, '.html')).includes(`<p>${draft.answer}</p>`);
        return { verified, job_id, pdf_sha256: digest(readFileSync(f.file(pdf))), answer: draft.answer,
          candidate_motivation: verified && answer.startsWith('I enjoy ') };
      } });
      assert.equal(result.status, 'needs_input');
      assert.deepEqual(result.counts, zero);
      applications.push(result.status);
      return result;
    }

    assert.match(offer.url, /^https:\/\/fixture\.invalid\/jobs\/\d{2}$/);
    const formUrl = `${origin}${new URL(offer.url).pathname}/form`;
    let browser, launchError, checks = 0;
    const launch = chromium.launch.bind(chromium);
    const spy = t.mock.method(chromium, 'launch', async options => {
      try {
        browser = await launch(options);
        return browser;
      } catch (error) {
        launchError = error;
        throw error;
      }
    });
    try {
      const fixture = { rehearsalServer,
        async checkEmployer(url) {
          assert.equal(url, offer.url);
          const posting = await f.verify(offer);
          checks++;
          return { url: posting.employerUrl, result: posting.live === 'open' ? 'active' : 'uncertain',
            complete: posting.live === 'open', jd: posting.jd, sameRole: posting.sameRole, formUrl };
        },
      };
      const result = budget.source === 'scheduled'
        ? await prepareScheduledApplication(request, fixture)
        : await prepareApplication({ ...inputs, ...fixture, profile: {}, employerUrl: offer.url,
          readInputs: () => readOfferInputs({ dataRoot, verbatimJd: offer.verbatimJd }) });
      if (launchError) throw launchError;
      assert.equal(result.status, 'ready', result.reason);
      assert.equal(typeof result.close, 'function');
      assert.ok(!sessions.has(job_id));
      sessions.set(job_id, { result, browser, formUrl });
      assert.equal(checks, 2);
      assert.equal(result.location.url, formUrl);
      assert.deepEqual(result.counts, zero);
      applications.push(result.status);
      return result;
    } finally {
      spy.mock.restore();
      if (!sessions.has(job_id)) await browser?.close();
    }
  }
  async function review(jobs) {
    const live = new Set();
    for (const [id, { browser, result, formUrl }] of sessions) {
      const job = jobs.find(j => j.job_id === id);
      assert.equal(job.status, 'ready');
      assert.equal(job.revision, result.revision);
      assert.equal(job.verified.form.fingerprint, job.fingerprint);
      assert.equal(job.verified.form.attachment, job.verified.review.pdf_sha256);
      assert.equal(browser.isConnected(), true);
      const [page] = browser.contexts()[0].pages();
      assert.equal(page.url(), formUrl);
      assert.equal(await page.locator('input:not([type=file])').inputValue(), 'Friday');
      assert.equal(await page.locator('input[type=file]').evaluate(el => el.files[0].name), basename(job.expected.pdf));
      assert.equal(await page.evaluate(() => window.submitEvents), 0);
      assert.deepEqual(result.counts, zero);
      live.add(id);
    }
    return live;
  }
  return { prepare, applications, requests, review, close, pending: cv.pending };
}
