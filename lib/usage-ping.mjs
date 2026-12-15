// @ts-check
/**
 * usage-ping.mjs: the one opt-in anonymous install count.
 *
 * career-fetch runs on the user's machine and sends nothing about them. The
 * one exception is this count, and only after the user says yes:
 *
 *   - Asked once. The answer lives in {DATA_ROOT}/data/usage-consent.json.
 *     Until there is an answer, nothing is sent.
 *   - One request per install. The body is the literal `{"event":"install"}`:
 *     no name, email, CV, profile, tracker, install id, version or OS.
 *   - Sent only to COUNTER_URL. While that is empty (no counter deployed yet),
 *     a yes is recorded and nothing is sent; the count goes out on the next
 *     start after the address is set.
 *   - Any server that receives a request sees the sender's IP address. The
 *     consent text says so.
 *
 * `CAREER_FETCH_NO_USAGE_PING=1` turns it off for good (CI, tests, a user who
 * wants a hard off switch), whatever the stored answer.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { renameSyncWithRetry } from './rename-retry.mjs';

/**
 * Where the count goes: the deployed counter's POST endpoint, for example
 * `https://career-fetch-count.<account>.workers.dev/ping`. Empty until the
 * maintainer deploys `counter/worker.js`; see `counter/README.md`.
 */
export const COUNTER_URL = '';

export const CONSENT_FILE = join('data', 'usage-consent.json');
export const PING_BODY = '{"event":"install"}';

/**
 * @typedef {{ v: 1, answer: 'yes' | 'no', answeredAt: string, sentAt?: string }} Consent
 */

/** @param {string} root */
function consentPath(root) {
  return join(root, CONSENT_FILE);
}

/**
 * The stored answer, or null when the user has not been asked yet. A file that
 * cannot be read or parsed counts as not asked, so the prompt shows again
 * rather than sending on a guess.
 * @param {string} root
 * @returns {Consent | null}
 */
export function readConsent(root) {
  try {
    const raw = JSON.parse(readFileSync(consentPath(root), 'utf8'));
    if (raw && raw.v === 1 && (raw.answer === 'yes' || raw.answer === 'no') && typeof raw.answeredAt === 'string') {
      return raw;
    }
  } catch {
    /* missing or unreadable: not asked */
  }
  return null;
}

/**
 * @param {string} root
 * @param {Consent} consent
 */
function writeConsent(root, consent) {
  const file = consentPath(root);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(consent, null, 2)}\n`);
  renameSyncWithRetry(tmp, file);
}

/**
 * Record the user's answer. Answering again replaces the earlier answer; a
 * count already sent stays sent (it is one +1 and holds nothing to delete).
 * @param {string} root
 * @param {'yes' | 'no'} answer
 * @param {Date} [now]
 * @returns {Consent}
 */
export function recordConsent(root, answer, now = new Date()) {
  if (answer !== 'yes' && answer !== 'no') throw new Error(`answer must be "yes" or "no", got ${JSON.stringify(answer)}`);
  const prev = readConsent(root);
  /** @type {Consent} */
  const next = { v: 1, answer, answeredAt: now.toISOString() };
  if (prev?.sentAt) next.sentAt = prev.sentAt;
  writeConsent(root, next);
  return next;
}

/**
 * Whether the consent prompt should show: no answer yet, and the off switch
 * is not set.
 * @param {string} root
 * @param {NodeJS.ProcessEnv} [env]
 */
export function shouldAsk(root, env = process.env) {
  if (env.CAREER_FETCH_NO_USAGE_PING === '1') return false;
  return readConsent(root) === null;
}

/**
 * Send the count when the user said yes, it has not been sent, and a counter
 * address exists. Never throws: a failed send is retried on a later start.
 * @param {string} root
 * @param {{ env?: NodeJS.ProcessEnv, url?: string, fetchImpl?: typeof fetch, now?: Date, timeoutMs?: number }} [opts]
 * @returns {Promise<'sent' | 'already-sent' | 'not-consented' | 'no-counter' | 'disabled' | 'failed'>}
 */
export async function sendIfConsented(root, opts = {}) {
  const { env = process.env, url = COUNTER_URL, fetchImpl = fetch, now = new Date(), timeoutMs = 5000 } = opts;
  if (env.CAREER_FETCH_NO_USAGE_PING === '1') return 'disabled';
  const consent = readConsent(root);
  if (!consent || consent.answer !== 'yes') return 'not-consented';
  if (consent.sentAt) return 'already-sent';
  if (!url) return 'no-counter';
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: PING_BODY,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return 'failed';
  } catch {
    return 'failed';
  }
  writeConsent(root, { ...consent, sentAt: now.toISOString() });
  return 'sent';
}

/** @param {string} root */
export function consentFileExists(root) {
  return existsSync(consentPath(root));
}
