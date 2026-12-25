import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyReply, matchCandidates, reviewCandidates } from '../reply-matcher.mjs';
import { candidateReceipt } from '../lib/reply-proposals.mjs';

const apps = [
  { num: 2, company: 'Fictional Works', role: 'Backend Engineer', notes: 'careers@fixture.example', status: 'Applied' },
  { num: 7, company: 'Fictional Works', role: 'Frontend Engineer', notes: '', status: 'Applied' },
];
const invite = {
  message_id: 'pasted-123-first', from: 'jobs@fixture.example',
  subject: 'Fictional Works interview invitation', body_snippet: 'We would like to invite you to an interview.',
};

test('a unique labeled job ID within one employer resolves a tie but conflicting evidence never preselects', () => {
  const rows = apps.map((app, i) => ({ ...app, notes: `Job ID: ABC${1000 + i}` }));
  const match = subject => matchCandidates([{ ...invite, subject: `Fictional Works ${subject}` }], rows)[0];
  assert.equal(match('Interview, job ID: ABC1001').application_num, 7);
  assert.equal(match('Backend Engineer, job ID: ABC1001').application_num, null);
  assert.equal(match('job ID: ABC1001 and job ID: ABC1000').application_num, null);
  assert.equal(match('job ID: ABC9999').application_num, null);
});

test('a sender domain on just one application does not decide between jobs', () => {
  for (const subject of [invite.subject, 'Interview invitation', 'Fictional Works — Engineer']) {
    const [match] = matchCandidates([{ ...invite, subject }], apps);
    assert.equal(match.application_num, null);
    assert.equal(match.application_nums, undefined, 'no batch proposal');
    assert.deepEqual(match.candidate_nums, [2, 7]);
  }
});

test('one exact title breaks a shared-word tie; two named titles require a choice', () => {
  const named = title => matchCandidates([{ ...invite, from: '', subject: `Fictional Works: ${title}` }], apps)[0];
  assert.equal(named('Frontend Engineer').application_num, 7);
  assert.deepEqual(named('Frontend Engineer or Backend Engineer').candidate_nums, [2, 7]);
});

test('a team name is not a whole title, even when one title is its prefix', () => {
  const roles = [{ ...apps[0], role: 'Data Engineer' }, { ...apps[1], role: 'Data Engineering Manager' }];
  const forTitle = title => matchCandidates([{ ...invite, from: '', subject: `Fictional Works: ${title}` }], roles)[0];
  assert.deepEqual(forTitle('Data Engineering team').candidate_nums, [2, 7]);
  assert.equal(forTitle('Data Engineering Manager').application_num, 7);
  assert.equal(forTitle('Data   Engineer (remote)').application_num, 2);
});

test('dated employer-only rejection leaves Interview and Applied rows for explicit review', () => {
  const tracker = `| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|---|---|---|---|---|---|---|---|
| 2 | 2026-06-01 | Fictional Works | Backend Engineer | 4/5 | Applied | - | - | |
| 7 | 2026-06-02 | Fictional Works | Frontend Engineer | 4/5 | Interview | - | - | |`;
  const [review] = reviewCandidates([{
    received_at: '2026-06-20', subject: 'Fictional Works', signal: 'rejection',
  }], tracker).reviews;
  assert.equal(review.preview.suggestedNum, null);
  assert.deepEqual(review.preview.choices.filter(c => c.actionable).map(c => c.num), [2, 7]);
  assert.deepEqual(review.writerArgs(7).slice(0, 3), ['--row', '7', 'Rejected']);
});

test('receipts stay read-only and invitations can propose Interview', () => {
  for (const subject of ['Application received', '已收到您的履歷']) {
    const receipt = { subject, body_snippet: 'If there is a match, we will invite you to an interview.' };
    assert.equal(classifyReply(receipt).suggestedTrackerUpdate, 'none');
  }
  assert.equal(classifyReply({ subject: '面試邀請' }).suggestedTrackerUpdate, 'Interview');
  assert.equal(classifyReply(invite).suggestedTrackerUpdate, 'Interview');
});

test('direct Traditional Chinese invitations outrank an opening receipt, not conditional invitations', () => {
  const body_snippet = '已收到您的履歷，邀請您參加面試。';
  for (const subject of ['面試邀請', '履歷收件通知']) {
    assert.equal(classifyReply({ subject, body_snippet }).type, 'Interview');
  }
  assert.equal(classifyReply({ subject: '面試邀請', body_snippet: '已收到您的履歷。' }).type, 'Interview');
  for (const conditional of ['若符合條件，邀請您參加面試。', '如果通過審核，您將會收到面試邀請。', '通過審核後將邀請您參加面試。', '通過審核後會邀請您參加面試。']) {
    assert.equal(classifyReply({ subject: '已收到您的履歷', body_snippet: conditional }).suggestedTrackerUpdate, 'none');
  }
});

test('two pastes produce one review; its receipt prevents a later replay on either row', () => {
  const pasted = { ...invite, message_id: 'pasted-999-second' };
  assert.equal(reviewCandidates([invite, pasted], '').reviews.length, 1);
  const accepted = [apps[0], { ...apps[1], notes: `existing; ${candidateReceipt(invite)}`, status: 'Offer' }];
  const [match] = matchCandidates([pasted], accepted);
  assert.equal(match.application_num, null);
  assert.equal(match.candidate_nums, undefined);
  assert.deepEqual(match.signals, ['already-reviewed']);
});

test('a conflicting copy of one identified message blocks both proposals', () => {
  const message = { ...invite, message_id: 'stable' };
  const conflict = { ...message, subject: 'Different message' };
  assert.deepEqual(reviewCandidates([message, conflict, message], ''), { reviews: [], conflicts: 1 });
});
