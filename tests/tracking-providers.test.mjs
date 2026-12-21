import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readProvider } from '../integrations/tracking/providers.mjs';

const now = new Date('2026-02-08T12:00:00Z');
const account = 'candidate@example.test';
const peer = 'jobs@firm.test';
const google = { provider: 'google', account, now };
const microsoft = { provider: 'microsoft', account, now };
const auth = {
  auth_method: 'oauth2',
  scopes: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/calendar.events.readonly'],
};
const profile = { emailAddress: account.toUpperCase() };
const context = {
  authType: 'Delegated', account, environment: 'Global',
  scopes: ['Calendars.Read', 'Mail.Read', 'openid', 'offline_access'],
};
const graph = 'https://graph.microsoft.com/v1.0/me/';
const person = address => ({ emailAddress: { address } });
const empty = { value: [] };
const noMail = { resultSizeEstimate: 0 };

function fake(...replies) {
  const calls = [];
  const run = async (file, args, input) => {
    calls.push({ file, args, input: input && JSON.parse(input) });
    const value = replies.shift();
    if (value instanceof Error) throw value;
    return typeof value === 'string' ? value : JSON.stringify(value);
  };
  return { calls, run };
}

test('no content read for missing, mismatched, write-enabled or non-delegated contexts', async () => {
  for (const [request, ...responses] of [
    [{ ...google, account: '' }], [{ ...microsoft, account: 'not-an-email' }],
    [google, auth, { emailAddress: peer }],
    [google, { ...auth, scopes: [...auth.scopes, 'https://www.googleapis.com/auth/gmail.modify'] }],
    [google, { auth_method: 'oauth2' }],
    [microsoft, { ...context, account: peer }],
    [microsoft, { ...context, authType: 'AppOnly' }],
    [microsoft, { ...context, scopes: [...context.scopes, 'Mail.ReadWrite'] }],
    [microsoft, { ...context, scopes: ['Mail.Read'] }],
  ]) {
    const { calls, run } = fake(...responses);
    await assert.rejects(readProvider(request, run));
    assert.equal(calls.length, responses.length);
  }
});

test('Gmail reads labeled metadata only, follows pages and checks the exact local window', async () => {
  const message = (id, at, from) => ({
    id, internalDate: String(Date.parse(at)), snippet: 'Here <b>it</b>\n is.',
    payload: { headers: [
      { name: 'Subject', value: 'Application received' }, { name: 'from', value: from },
      { name: 'To', value: `${account}, "Careers, Team" <${peer}>` },
    ] },
  });
  const { calls, run } = fake(auth, profile,
    { messages: [{ id: 'a' }], nextPageToken: 'second' },
    message('a', '2026-02-01T12:00:00Z', `Recruiting <${peer}>`),
    { messages: [{ id: 'old' }] }, message('old', '2026-02-01T11:59:59Z', peer),
    { messages: [{ id: 'b' }] }, message('b', now, account),
    { items: [] }, { kind: 'calendar#events' });
  const rows = await readProvider(google, run);
  assert.deepEqual(rows, [
    { kind: 'inbox', id: 'a', at: '2026-02-01T12:00:00.000Z', subject: 'Application received', address: peer, text: 'Here it is.' },
    { kind: 'sent', id: 'b', at: now.toISOString(), subject: 'Application received', address: peer, text: 'Here it is.' },
  ]);
  const params = index => JSON.parse(calls[index].args.at(-3));
  assert.ok(calls.every(c => c.file === 'gws'));
  assert.equal(params(3).format, 'metadata');
  assert.match(params(2).q, /label:CareerFetch in:inbox after:\d+ before:\d+/);
  assert.equal(params(4).pageToken, 'second');
  assert.match(params(6).q, /label:CareerFetch in:sent/);
});

test('Google expands interview instances and excludes non-interviews, declined, deleted and out-of-range events', async () => {
  const event = {
    id: 'occurrence1', start: { dateTime: '2026-02-09T12:00:00+08:00' },
    summary: 'Interview 面試', organizer: { self: true, email: account }, attendees: [{ email: peer }],
  };
  const { calls, run } = fake(auth, profile, noMail, noMail, {
    items: [
      event, { ...event, id: 'declined', attendees: [...event.attendees, { self: true, responseStatus: 'declined' }] },
      { ...event, id: 'deleted', status: 'cancelled' }, { ...event, id: 'all', start: { date: '2026-02-09' } },
      { ...event, id: 'other', summary: 'Lunch' }, { ...event, id: 'late', start: { dateTime: '2026-02-22T12:00:00Z' } },
    ], nextPageToken: 'next',
  }, { items: [{ ...event, id: 'occurrence2' }] }, { items: [event] });
  const rows = await readProvider(google, run);
  assert.deepEqual(rows.map(r => r.id), ['occurrence1', 'occurrence2']);
  assert.equal(rows[0].at, '2026-02-09T04:00:00.000Z');
  assert.equal(rows[0].address, peer);
  const params = calls.slice(4).map(c => JSON.parse(c.args.at(-3)));
  assert.ok(params.every(p => p.singleEvents && p.timeMin === now.toISOString() && p.q));
  assert.equal(params[1].pageToken, 'next');
});

test('Graph reconstructs paged category queries and keeps the first non-self counterparty', async () => {
  const item = {
    id: 'm1', subject: 'Position', from: person(peer), categories: ['CareerFetch'],
    bodyPreview: 'x'.repeat(350), receivedDateTime: '2026-02-08T01:00:00Z',
  };
  const { calls, run } = fake(context,
    { value: [item], '@odata.nextLink': `${graph}mailFolders/inbox/messages?$skiptoken=a%2Bb&$select=body` },
    { value: [{ ...item, id: 'future', receivedDateTime: '2026-02-09T01:00:00Z' },
      { ...item, id: 'other', categories: [] }, { ...item, id: 'self', from: person(account) }] },
    { value: [{ ...item, id: 'm2', from: person(account), toRecipients: [person(account), person(peer)], sentDateTime: now.toISOString() }] },
    empty);
  const rows = await readProvider(microsoft, run);
  assert.deepEqual(rows.map(r => [r.kind, r.address, r.text.length]), [['inbox', peer, 300], ['sent', peer, 300]]);
  assert.ok(calls.every(c => c.file === 'pwsh' && c.args.includes('-NonInteractive') && c.args.includes('-NoProfile')));
  assert.ok(calls.slice(1).every(c => c.input.context === JSON.stringify(context)));
  const url = new URL(calls[2].input.uri);
  assert.equal(url.searchParams.get('$skiptoken'), 'a+b');
  assert.match(url.searchParams.get('$filter'), /receivedDateTime ge .*categories\/any\(c:c eq 'CareerFetch'\)/);
  assert.notEqual(url.searchParams.get('$select'), 'body');
  assert.match(calls[3].input.uri, /sentitems\/messages/);
  assert.match(new URL(calls[4].input.uri).searchParams.get('$filter'), /contains\(subject,'interview'\)/);
});

test('Graph refuses conflicting copies of a message across pages', async () => {
  const item = {
    id: 'repeat', subject: 'Position', from: person(peer), categories: ['CareerFetch'], receivedDateTime: now.toISOString(),
  };
  const { run } = fake(context,
    { value: [item], '@odata.nextLink': `${graph}mailFolders/inbox/messages?$skip=1` },
    { value: [{ ...item, subject: 'Other position' }] }, empty, empty);
  await assert.rejects(readProvider(microsoft, run), /Conflicting tracking records/);
});

test('Graph UTC instance identity survives rescheduling; skips cancelled, declined, all-day and self-only events', async () => {
  const event = {
    id: 'instance', seriesMasterId: 'series', originalStart: '2026-02-09T00:00:00Z',
    subject: '面試', start: { dateTime: '2026-02-10T01:02:03.0000000', timeZone: 'UTC' },
    organizer: person(peer), attendees: [person(account)], responseStatus: { response: 'accepted' },
  };
  const { run } = fake(context, empty, empty, { value: [
    event, { ...event, seriesMasterId: 'deleted', isCancelled: true },
    { ...event, seriesMasterId: 'all', isAllDay: true },
    { ...event, seriesMasterId: 'declined', responseStatus: { response: 'declined' } },
    { ...event, seriesMasterId: 'private', organizer: person(account) },
  ] });
  assert.deepEqual(await readProvider(microsoft, run), [{
    kind: 'calendar', id: 'series:2026-02-09T00:00:00.000Z', at: '2026-02-10T01:02:03.000Z',
    subject: '面試', address: peer, text: '面試',
  }]);
});

test('Graph refuses links to other hosts, paths and unexpected continuation formats', async () => {
  for (const link of [
    'https://other.test/v1.0/me/mailFolders/inbox/messages?$skip=2',
    `${graph}calendarView?$skip=2`, `${graph}mailFolders/inbox/messages?foo=bar`,
  ]) {
    const { run, calls } = fake(context, { value: [], '@odata.nextLink': link });
    await assert.rejects(readProvider(microsoft, run));
    assert.equal(calls.length, 2);
  }
});

test('failed pages, incomplete data and limits reject the entire read without leaking details', async () => {
  const privateText = 'private-response-content';
  const next = { messages: [], nextPageToken: 'again' };
  for (const [request, ...responses] of [
    [google, auth, profile, next, next],
    [google, auth, profile, noMail, noMail, { items: [] }, new Error(privateText)],
    [microsoft, context, empty, { error: { message: privateText } }],
    [microsoft, context, empty, empty, privateText],
    [microsoft, context, empty, {}],
    [microsoft, context, { value: Array(51).fill({ categories: [] }) }],
  ]) {
    const { run, calls } = fake(...responses);
    await assert.rejects(readProvider(request, run), error =>
      !error.message.includes(privateText) && !error.message.includes(account) && !error.cause);
    assert.equal(calls.length, responses.length);
  }
});
