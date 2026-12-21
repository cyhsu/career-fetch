import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DAY = 86_400_000;
const TAG = 'CareerFetch';
const INTERVIEW = /\binterviews?\b|面試/iu;
const GRAPH = 'https://graph.microsoft.com/v1.0/me/';
const GRAPH_SCRIPT = fileURLToPath(new URL('./graph.ps1', import.meta.url));
const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/calendar.events.readonly',
];

class TrackingError extends Error {}

function check(ok, message = 'Invalid or incomplete tracking response.') {
  if (!ok) throw new TrackingError(message);
}

function invoke(file, args, input = '') {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, {
      timeout: 30_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true,
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin.on('error', reject);
    child.stdin.end(input);
  });
}

function parse(raw) {
  const data = JSON.parse(raw);
  check(data && typeof data === 'object' && !Array.isArray(data) && !data.error && !data.errors);
  return data;
}

function scopes(granted, required, extras) {
  const allowed = new Set([...required, 'openid', 'email', 'profile', ...extras]);
  check(Array.isArray(granted) && required.every(s => granted.includes(s)) &&
    granted.every(s => allowed.has(s)), 'Expected only read-only tracking scopes.');
}

function email(value) {
  const cleaned = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return cleaned.length <= 254 && /^[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z0-9-]+$/.test(cleaned) ? cleaned : '';
}

function preview(value, max = 300) {
  return String(value ?? '').replace(/<[^>]*>/g, ' ')
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, max);
}

function timestamp(value) {
  check(typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value));
  return Date.parse(value);
}

function collect(account, now) {
  const start = now - 7 * DAY;
  const end = now + 14 * DAY;
  const rows = new Map();
  let mail = 0;
  let events = 0;
  return {
    start, end, now, rows,
    count(kind) {
      check(kind === 'calendar' ? ++events <= 100 : ++mail <= 50,
        'Tracking result limit exceeded. Narrow the matching items.');
    },
    add(kind, id, time, title, addresses, text) {
      check(typeof id === 'string' && id.length && Number.isFinite(time));
      const subject = preview(title, 240);
      if (kind === 'calendar') {
        if (time < now || time >= end || !INTERVIEW.test(subject)) return;
      } else if (time < start || time > now) return;
      const address = addresses.map(email).find(a => a && a !== account);
      if (!address) return;
      const key = `${kind}:${id}`;
      const item = {
        kind, id, at: new Date(time).toISOString(), subject, address,
        text: preview(text ?? subject),
      };
      check(!rows.has(key) || JSON.stringify(rows.get(key)) === JSON.stringify(item),
        'Conflicting tracking records. Retry the full read.');
      rows.set(key, item);
    },
  };
}

async function* pages(load, kind, out) {
  const seen = new Set();
  let cursor;
  do {
    check(seen.size < 5 && !seen.has(cursor), 'Tracking pagination incomplete or repeated.');
    seen.add(cursor);
    const { items, next } = await load(cursor);
    check(Array.isArray(items) && (next === undefined || (typeof next === 'string' && next.length)));
    for (const item of items) {
      out.count(kind);
      yield item;
    }
    cursor = next;
  } while (cursor);
}

function mailboxes(headers, names) {
  return headers.filter(h => names.includes(h.name.toLowerCase())).flatMap(h =>
    h.value.replace(/"(?:[^"\\]|\\.)*"/g, '').split(',').map(part =>
      email(part.match(/<([^<>]+)>/)?.[1] ?? part)));
}

async function google(run, account, out) {
  const gws = async (method, params) => parse(await run('gws', [
    ...method.split(' '), ...(params ? ['--params', JSON.stringify(params), '--format', 'json'] : []),
  ]));
  const status = await gws('auth status');
  check(status.auth_method === 'oauth2' && status.token_valid !== false, 'Expected a signed-in Google user.');
  scopes(status.scopes, GOOGLE_SCOPES, [
    'https://www.googleapis.com/auth/userinfo.email', 'https://www.googleapis.com/auth/userinfo.profile',
  ]);
  const profile = await gws('gmail users getProfile', { userId: 'me', fields: 'emailAddress' });
  check(email(profile.emailAddress) === account, 'Google account mismatch.');
  for (const kind of ['inbox', 'sent']) {
    const load = async pageToken => {
      const page = await gws('gmail users messages list', {
        userId: account, maxResults: 25, pageToken, fields: 'messages(id),nextPageToken,resultSizeEstimate',
        q: `label:${TAG} in:${kind} after:${Math.floor(out.start / 1000) - 1} before:${Math.floor(out.now / 1000) + 1}`,
      });
      return { items: page.messages ?? (page.resultSizeEstimate === 0 ? [] : undefined), next: page.nextPageToken };
    };
    for await (const { id } of pages(load, kind, out)) {
      check(typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id));
      const message = await gws('gmail users messages get', {
        userId: account, id, format: 'metadata', metadataHeaders: ['Subject', 'From', 'To', 'Cc'],
        fields: 'id,internalDate,snippet,payload(headers)',
      });
      check(message.id === id && /^\d+$/.test(message.internalDate));
      const headers = message.payload.headers;
      const from = mailboxes(headers, ['from']);
      if (kind === 'sent' && !from.includes(account)) continue;
      out.add(kind, id, Number(message.internalDate), headers.find(h => /^subject$/i.test(h.name))?.value,
        kind === 'sent' ? mailboxes(headers, ['to', 'cc']) : from, message.snippet);
    }
  }

  for (const q of ['interview', '面試']) {
    const load = async pageToken => {
      const page = await gws('calendar events list', {
        calendarId: account, singleEvents: true, showDeleted: false, q, maxResults: 25, pageToken,
        timeMin: new Date(out.now).toISOString(), timeMax: new Date(out.end).toISOString(),
        fields: 'kind,nextPageToken,items(id,status,start,summary,organizer(email,self),attendees(email,self,responseStatus))',
      });
      return { items: page.items ?? (page.kind === 'calendar#events' ? [] : undefined), next: page.nextPageToken };
    };
    for await (const event of pages(load, 'calendar', out)) {
      if (event.status === 'cancelled' || event.start?.date) continue;
      const attendees = event.attendees ?? [];
      const self = a => a.self || email(a.email) === account;
      if (attendees.some(a => self(a) && a.responseStatus === 'declined')) continue;
      const participants = [event.organizer, ...attendees].filter(a => a && !self(a));
      out.add('calendar', event.id, timestamp(event.start.dateTime), event.summary, participants.map(a => a.email));
    }
  }
}

// Treat a nextLink as opaque cursor data, never as the URI for a request.
function continuation(link, endpoint) {
  const url = new URL(link);
  check(url.origin + url.pathname === endpoint && !url.username && !url.password && !url.hash);
  const cursors = [...url.searchParams].filter(([name]) => name === '$skip' || name === '$skiptoken');
  check(cursors.length === 1 && cursors[0][1].length > 0);
  return new URLSearchParams(cursors).toString();
}

async function microsoft(run, account, out) {
  const pwsh = input => run('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', GRAPH_SCRIPT],
    JSON.stringify(input));
  const context = await pwsh({});
  const auth = parse(context);
  check(auth.authType === 'Delegated' && auth.environment === 'Global' && email(auth.account) === account,
    'Expected a matching delegated Microsoft account in the global cloud.');
  scopes(auth.scopes, ['Mail.Read', 'Calendars.Read'], ['User.Read', 'offline_access']);

  for (const kind of ['inbox', 'sent', 'calendar']) {
    const calendar = kind === 'calendar';
    const sent = kind === 'sent';
    const dateField = sent ? 'sentDateTime' : 'receivedDateTime';
    const endpoint = GRAPH + (calendar ? 'calendarView' : `mailFolders/${sent ? 'sentitems' : 'inbox'}/messages`);
    const params = new URLSearchParams(calendar ? {
      startDateTime: new Date(out.now).toISOString(), endDateTime: new Date(out.end).toISOString(),
      $filter: "contains(subject,'interview') or contains(subject,'面試')",
      $select: 'id,subject,start,organizer,attendees,isCancelled,isAllDay,responseStatus,seriesMasterId,originalStart',
    } : {
      $filter: `${dateField} ge ${new Date(out.start).toISOString()} and ${dateField} le ${new Date(out.now).toISOString()} and categories/any(c:c eq '${TAG}')`,
      $select: `id,subject,from,${dateField},bodyPreview,categories${sent ? ',toRecipients,ccRecipients' : ''}`,
    });
    params.set('$top', '25');
    const load = async cursor => {
      const uri = `${endpoint}?${params}${cursor ? `&${cursor}` : ''}`;
      const page = parse(await pwsh({ context, uri }));
      const link = page['@odata.nextLink'];
      return { items: page.value, next: link === undefined ? undefined : continuation(link, endpoint) };
    };
    for await (const item of pages(load, kind, out)) {
      const address = person => person?.emailAddress?.address;
      if (!calendar) {
        check(Array.isArray(item.categories));
        if (!item.categories.includes(TAG) || (sent && email(address(item.from)) !== account)) continue;
        const recipients = sent ? [...item.toRecipients, ...(item.ccRecipients ?? [])] : [item.from];
        out.add(kind, item.id, timestamp(item[dateField]), item.subject, recipients.map(address), item.bodyPreview);
        continue;
      }
      if (item.isCancelled || item.isAllDay || item.responseStatus?.response === 'declined') continue;
      const attendees = item.attendees ?? [];
      if (attendees.some(a => email(address(a)) === account && a.status?.response === 'declined')) continue;
      const { dateTime, timeZone } = item.start;
      check(timeZone === 'UTC');
      const time = timestamp(/(?:Z|[+-]\d\d:\d\d)$/.test(dateTime) ? dateTime : `${dateTime}Z`);
      const id = item.seriesMasterId && item.originalStart
        ? `${item.seriesMasterId}:${new Date(timestamp(item.originalStart)).toISOString()}` : item.id;
      out.add(kind, id, time, item.subject, [item.organizer, ...attendees].map(address));
    }
  }
}

export async function readProvider({ provider, account, now }, run = invoke) {
  check(provider === 'google' || provider === 'microsoft', 'Unknown tracking provider.');
  account = email(account);
  check(account && now instanceof Date && Number.isFinite(now.getTime()), 'Expected an account email and a valid date.');
  const out = collect(account, now.getTime());
  try {
    await (provider === 'google' ? google : microsoft)(run, account, out);
    return [...out.rows.values()];
  } catch (error) {
    if (error instanceof TrackingError) throw error;
    // CLI stderr, argument lists, response bodies and parsing exceptions can all contain private data.
    throw new TrackingError('Tracking read failed. Check the CLI, authentication and provider filters.');
  }
}
