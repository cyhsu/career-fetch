// lib/usage-ping.mjs: nothing is sent before a yes, the body is a bare +1,
// it is sent once, and the off switch wins over a stored yes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONSENT_FILE, PING_BODY, readConsent, recordConsent, sendIfConsented, shouldAsk } from '../lib/usage-ping.mjs';

const URL_ = 'https://counter.example.test/ping';
const env = {};
function root() { return mkdtempSync(join(tmpdir(), 'usage-ping-')); }
function recorder(status = 204) {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return { ok: status < 400, status }; };
  return { calls, fetchImpl };
}

test('no answer: ask, and send nothing', async () => {
  const dir = root();
  try {
    const { calls, fetchImpl } = recorder();
    assert.equal(shouldAsk(dir, env), true);
    assert.equal(await sendIfConsented(dir, { env, url: URL_, fetchImpl }), 'not-consented');
    assert.equal(calls.length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('no: never sends, and is not asked again', async () => {
  const dir = root();
  try {
    const { calls, fetchImpl } = recorder();
    recordConsent(dir, 'no');
    assert.equal(shouldAsk(dir, env), false);
    assert.equal(await sendIfConsented(dir, { env, url: URL_, fetchImpl }), 'not-consented');
    assert.equal(calls.length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('yes: sends one bare +1, once', async () => {
  const dir = root();
  try {
    const { calls, fetchImpl } = recorder();
    recordConsent(dir, 'yes');
    assert.equal(await sendIfConsented(dir, { env, url: URL_, fetchImpl }), 'sent');
    assert.equal(await sendIfConsented(dir, { env, url: URL_, fetchImpl }), 'already-sent');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, URL_);
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.body, PING_BODY);
    assert.deepEqual(JSON.parse(PING_BODY), { event: 'install' });
    assert.ok(readConsent(dir).sentAt);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('yes with no counter address yet: records, sends nothing, sends later', async () => {
  const dir = root();
  try {
    const { calls, fetchImpl } = recorder();
    recordConsent(dir, 'yes');
    assert.equal(await sendIfConsented(dir, { env, url: '', fetchImpl }), 'no-counter');
    assert.equal(calls.length, 0);
    assert.equal(await sendIfConsented(dir, { env, url: URL_, fetchImpl }), 'sent');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a failed send is retried later, not marked sent', async () => {
  const dir = root();
  try {
    recordConsent(dir, 'yes');
    assert.equal(await sendIfConsented(dir, { env, url: URL_, fetchImpl: recorder(500).fetchImpl }), 'failed');
    assert.equal(readConsent(dir).sentAt, undefined);
    const thrower = async () => { throw new Error('offline'); };
    assert.equal(await sendIfConsented(dir, { env, url: URL_, fetchImpl: thrower }), 'failed');
    assert.equal(await sendIfConsented(dir, { env, url: URL_, fetchImpl: recorder().fetchImpl }), 'sent');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CAREER_FETCH_NO_USAGE_PING=1 wins over a stored yes', async () => {
  const dir = root();
  try {
    const { calls, fetchImpl } = recorder();
    recordConsent(dir, 'yes');
    const off = { CAREER_FETCH_NO_USAGE_PING: '1' };
    assert.equal(shouldAsk(dir, off), false);
    assert.equal(await sendIfConsented(dir, { env: off, url: URL_, fetchImpl }), 'disabled');
    assert.equal(calls.length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an unreadable consent file counts as not asked, never as yes', async () => {
  const dir = root();
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, CONSENT_FILE), '{"answer":"yes"');
    const { calls, fetchImpl } = recorder();
    assert.equal(readConsent(dir), null);
    assert.equal(shouldAsk(dir, env), true);
    assert.equal(await sendIfConsented(dir, { env, url: URL_, fetchImpl }), 'not-consented');
    assert.equal(calls.length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a later no keeps the record that the count already went out', () => {
  const dir = root();
  try {
    recordConsent(dir, 'yes');
    const c = JSON.parse(readFileSync(join(dir, CONSENT_FILE), 'utf8'));
    writeFileSync(join(dir, CONSENT_FILE), JSON.stringify({ ...c, sentAt: '2026-12-14T00:00:00.000Z' }));
    recordConsent(dir, 'no');
    assert.equal(readConsent(dir).answer, 'no');
    assert.equal(readConsent(dir).sentAt, '2026-12-14T00:00:00.000Z');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the shipped counter address is the deployed HTTPS /ping endpoint', async () => {
  const { COUNTER_URL } = await import('../lib/usage-ping.mjs');
  assert.match(COUNTER_URL, /^https:\/\/[^/]+\/ping$/);
});
