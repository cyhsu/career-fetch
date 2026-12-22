import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { getCodeRoot, resolveTrackerPath } from '../path-resolver.mjs';
import { writeFileAtomic } from '../tracker-utils.mjs';
import { acquireDirLock, releaseOrWarn } from './dir-lock.mjs';
import { matchCandidates, parseReplyApps, reviewCandidates } from '../reply-matcher.mjs';
import { analyzeFromContent, loadFollowupsEnabled, parseFollowups } from '../followup-cadence.mjs';
import { getProfilePath } from '../web/src/lib/core/profile-path.mjs';
import { localDay } from '../web/src/lib/home/awaiting.mjs';
import { selectDueFollowups } from '../web/src/lib/core/followup-view.mjs';
import { listJobs } from './automation/state.mjs';

const fileFor = root => join(root, 'data', 'tracking', 'events.json');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const dayMs = 86_400_000;
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function optional(file, fallback = '') {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

function validSettings({ provider, account, daily }) {
  return ['google', 'microsoft'].includes(provider) && typeof account === 'string'
    && account.length <= 254 && /^[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z0-9-]+$/i.test(account)
    && (daily === null || (typeof daily === 'string' && timePattern.test(daily)));
}

function validEvent(event) {
  return event && ['inbox', 'sent', 'calendar'].includes(event.kind)
    && ['subject', 'address', 'text', 'at'].every(field => typeof event[field] === 'string')
    && /(?:Z|[+-]\d\d:\d\d)$/.test(event.at) && Number.isFinite(Date.parse(event.at));
}

export function readTracking(dataRoot) {
  const raw = optional(fileFor(dataRoot), null);
  if (raw === null) return { events: [] };
  const state = JSON.parse(raw);
  if (typeof state?.disconnected === 'string' && /^[a-f0-9]{64}$/.test(state.disconnected)
    && Object.keys(state).length === 1) {
    return { events: [], generation: state.disconnected };
  }
  if (state?.version !== 1 || !validSettings(state) || !Array.isArray(state.events)
    || !state.events.every(e => validEvent(e) && /^[a-f0-9]{64}$/.test(e.key))
    || state.tracker !== digest(resolveTrackerPath(dataRoot))) {
    throw new Error('Invalid tracking snapshot or changed tracker. Check the data root and reconnect.');
  }
  return state;
}

function scrub(value, max) {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, max);
}

// Each successful read replaces a bounded window, so canceled and moved
// interviews disappear. A failed page must never publish a partial window.
function normalize(events, state, now) {
  const unique = new Map();
  for (const event of events) {
    if (!validEvent(event) || typeof event.id !== 'string' || !event.id.trim()) throw new Error('Invalid provider event.');
    const { kind, id, address, text, subject } = event;
    const delta = Date.parse(event.at) - now.getTime();
    if (kind === 'calendar' ? delta < 0 || delta > 14 * dayMs : delta > 0 || delta < -7 * dayMs) continue;
    const key = digest([state.provider, state.account, kind, id]);
    const item = {
      key, kind, at: new Date(event.at).toISOString(), subject: scrub(subject, 300),
      address: scrub(address, 320), text: kind === 'calendar' ? '' : scrub(text, 1000),
    };
    if (unique.has(key) && JSON.stringify(unique.get(key)) !== JSON.stringify(item)) {
      throw new Error('Conflicting provider events.');
    }
    unique.set(key, item);
  }
  return [...unique.values()].sort((a, b) => a.at.localeCompare(b.at));
}

function candidate(e) {
  return { message_id: e.key, from: e.address, subject: e.subject, body_snippet: e.text, received_at: e.at };
}

export function syncedCandidates(state) {
  return state.events.filter(e => e.kind === 'inbox').map(candidate);
}

function followupsFile(root) {
  return process.env.CAREER_OPS_FOLLOWUPS
    ? resolve(getCodeRoot(), process.env.CAREER_OPS_FOLLOWUPS) : join(root, 'data', 'follow-ups.md');
}

export function trackingReviews(root, state = readTracking(root)) {
  const tracker = resolveTrackerPath(root);
  const override = process.env.CAREER_OPS_REPLY_CANDIDATES;
  const file = override ? resolve(getCodeRoot(), override) : join(root, 'data', 'reply-candidates.json');
  const pasted = JSON.parse(optional(file, '[]'));
  if (!Array.isArray(pasted)) throw new Error('Invalid reply candidate list.');
  return reviewCandidates([...pasted, ...syncedCandidates(state)], optional(tracker), optional(followupsFile(root)), tracker);
}

function draft({ num, company, role, via, status, nextFollowupDate }) {
  const topic = via ? role : `${role} (${company})`;
  const request = status === 'applied'
    ? 'I’m following up on my application. Is there an update on the hiring timeline?'
    : 'Could you share an update on next steps or let me know if you need anything else from me?';
  const requestZh = status === 'applied' ? '想請問目前的招募進度與預計時程。' : '想請問接下來的安排，或是否有需要我補充的資料。';
  return {
    num, company, role, via, date: nextFollowupDate,
    en: `Hello,\n\nI’m writing about ${topic}. ${request}\n\nThank you for your time.`,
    zh: `您好，\n\n關於 ${topic} 這個職缺，${requestZh}\n\n謝謝您撥空協助。`,
  };
}

export function briefing(root, state = readTracking(root), now = new Date()) {
  const file = resolveTrackerPath(root);
  const tracker = optional(file);
  const apps = parseReplyApps(tracker);
  const followups = optional(followupsFile(root));
  const contacts = parseFollowups(followups);
  const profilePath = getProfilePath(root);
  const enabled = loadFollowupsEnabled(profilePath);
  const { entries } = analyzeFromContent(tracker, followups, {
    enabled, profilePath, statusLogContent: optional(join(dirname(file), 'status-log.tsv')),
  });
  const { reviews, conflicts } = trackingReviews(root, state);
  const jobs = listJobs({ dataRoot: root });
  const appointments = state.events.filter(e => e.kind === 'calendar' && Date.parse(e.at) >= now.getTime()).map(e => {
    const [match] = matchCandidates([candidate(e)], apps, contacts);
    const choices = apps.filter(a => a.num === match.application_num);
    const app = match.confidence === 'high' && choices.length === 1 ? choices[0] : null;
    return { key: e.key, at: e.at, subject: e.subject, num: app?.num ?? null, role: app?.role, company: app?.company };
  });
  return {
    provider: state.provider ?? null, daily: state.daily ?? null, lastSync: state.lastSync ?? null,
    failed: Boolean(state.failed), today: localDay(now), tracked: apps.length, followupsEnabled: enabled,
    replies: reviews.length, actionable: reviews.filter(r => r.preview.choices.some(c => c.actionable)).length,
    approved: jobs.filter(job => job.verified.review?.approved).length,
    attention: jobs.filter(job => ['needs_input', 'needs_check'].includes(job.status)).length,
    conflicts, appointments, drafts: selectDueFollowups(entries, entries.length).map(draft),
  };
}

export function trackingSettings(state) {
  const { provider, account, daily, webSchedule, lastSync, failed } = state;
  return {
    provider: provider ?? null, accountHint: account?.replace(/^(.).*@/, '$1…@') ?? null,
    daily: daily ?? null, webSchedule: webSchedule === true, lastSync: lastSync ?? null, failed: Boolean(failed),
    revision: digest([state.generation, state.tracker, provider, account, daily, webSchedule, state.configured, lastSync]),
  };
}

export function tickDue(state, now) {
  if (!state.daily) return null;
  // A 23:59 occurrence may first be observed by the scheduler at 00:00.
  const occurrence = new Date(now);
  if (now.toTimeString().slice(0, 5) < state.daily) occurrence.setDate(occurrence.getDate() - 1);
  const due = localDay(occurrence);
  return due < state.configured || state.notified >= due ? null : due;
}

export async function trackingAction({ root, action, settings, readProvider, notify, now = new Date(), revision, web = false }) {
  const file = fileFor(root);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const lock = await acquireDirLock(`${file}.lock`, { timeoutMs: 3000, retryMs: 50, staleMs: 600_000 });
  const save = state => writeFileAtomic(file, JSON.stringify(state), { mode: 0o600 });
  try {
    const state = action === 'disconnect' && !web ? null : readTracking(root);
    if (web && revision !== trackingSettings(state).revision) throw new Error('stale-settings');
    if (action === 'disconnect') {
      // Erase account data without making an old, never-configured tab current again.
      save({ disconnected: digest(randomUUID()) });
      return { disconnected: true };
    }
    if (action === 'configure') {
      if (web && state.account && settings?.provider === state.provider && settings.account === '') {
        settings = { ...settings, account: state.account };
      }
      if (!settings || !validSettings(settings)) throw new Error('Invalid provider, account or daily time.');
      const { provider, daily } = settings;
      const account = settings.account.toLowerCase();
      if (state.provider && (state.provider !== provider || state.account !== account)) {
        throw new Error('Disconnect the previous account before switching.');
      }
      save({ ...state, version: 1, generation: randomUUID(), tracker: digest(resolveTrackerPath(root)), provider, account, daily,
        configured: localDay(now), webSchedule: web && daily !== null });
      return { provider, daily };
    }
    if (!['sync', 'tick'].includes(action)) throw new Error('Unknown tracking command.');
    const due = tickDue(state, now);
    if (action === 'tick' && (!due || (web && !state.webSchedule))) return { skipped: true };
    if (!state.provider) throw new Error('Configure a read-only source first.');
    if (action === 'sync' || state.lastTick !== due) {
      try {
        const records = await readProvider({ provider: state.provider, account: state.account, now });
        state.events = normalize(records, state, now);
      } catch (error) {
        save({ ...state, failed: true });
        throw error;
      }
      state.failed = false;
      state.lastSync = now.toISOString();
      if (action === 'tick') state.lastTick = due;
      save(state);
    }
    const summary = briefing(root, state, now);
    const counts = { replies: summary.replies, followups: summary.drafts.length, interviews: summary.appointments.length };
    if (action === 'tick') {
      await notify(counts);
      save({ ...state, notified: due });
    }
    return counts;
  } finally {
    releaseOrWarn(lock);
  }
}
