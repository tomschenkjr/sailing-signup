// Scenario tests for the agent pipeline's picker (.github/agents/pipeline/core.mjs).
// Each scenario is a GitHub snapshot in, a decision and actions out. S1–S20 match the design doc
// "Agent pipeline: states and transitions". Run: node --test tests/agents/pipeline.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, deriveIssue } from '../../.github/agents/pipeline/core.mjs';

const T = (h) => new Date(Date.UTC(2026, 11, 1) + h * 3600e3).toISOString(); // hours after Dec 1
const TOM = 'tomschenkjr';
const bot = (body, h = 1, updated = h) => ({ author: 'github-actions', bot: true, createdAt: T(h), updatedAt: T(updated), body });
const human = (body, h, author = TOM) => ({ author, bot: false, createdAt: T(h), updatedAt: T(h), body });
const label = (name, h, actor = TOM, type = 'labeled') => ({ type, label: name, actor, bot: actor === 'github-actions' || actor === 'claude', at: T(h) });
const ms = (number, title, openIssues = 1, closedIssues = 0) => ({ number, title, openIssues, closedIssues });
const M1 = ms(1, 'v0.8.1 - fixes'), M2 = ms(2, 'v0.9.0 - hosted MCP'), M3 = ms(3, 'v0.10.0 - playlists');

function issue(number, o = {}) {
  return { number, title: `Issue ${number}`, author: TOM, labels: [], milestone: null, lastEditedAt: null, editor: null, comments: [], events: [], ...o };
}
/** Planned at hour 1 (plan comment), approved by Tom at hour 2 unless `approved: false`. */
function planned(number, { milestone = M1, approved = true, labels = [], comments = [], events = [], plan = '' } = {}) {
  return issue(number, {
    milestone,
    labels: [...(approved ? ['approved'] : []), ...labels],
    comments: [bot(`<!-- agent:planner -->${plan}\n### Plan`), ...comments],
    events: [...(approved ? [label('approved', 2)] : []), ...events],
  });
}
const pr = (number, closes, o = {}) => ({ number, title: `PR ${number}`, state: 'OPEN', draft: false, labels: ['agent'], author: 'claude', createdAt: T(5), closedAt: null, closes, ...o });
const snap = ({ issues = [], prs = [], milestones = [M1, M2, M3], now = T(10) } = {}) => ({ now, approvers: [TOM], issues, prs, milestones });

const labelsOn = (r, n) => r.actions.filter((a) => a.type === 'labels' && a.issue === n);
const added = (r, n) => labelsOn(r, n).flatMap((a) => a.add);
const removed = (r, n) => labelsOn(r, n).flatMap((a) => a.remove);
const comments = (r, n) => r.actions.filter((a) => a.type === 'comment' && a.issue === n).map((a) => a.body);
const state = (r, n) => r.derived.find((d) => d.number === n).state;

test('S1: after an agent PR merges, the next approved issue builds', () => {
  const r = decide(snap({ issues: [planned(2)], prs: [pr(40, [1], { state: 'MERGED', closedAt: T(6) })] }));
  assert.equal(r.decision.action, 'build');
  assert.equal(r.decision.issue, 2);
  assert.deepEqual(added(r, 2), ['state:building']);
});

test('S2: a build that ended with no PR and no question is retried once, with a note', () => {
  const i = planned(2, { labels: ['state:building'], events: [label('state:building', 3, 'github-actions')] });
  const r = decide(snap({ issues: [i] }));
  assert.equal(state(r, 2), 'queued');
  assert.equal(r.decision.issue, 2);
  assert.match(comments(r, 2)[0], /tried once more/);
  // Removed, then added again: the fresh `labeled` event is how the next run counts attempts.
  assert.ok(removed(r, 2).includes('state:building') && added(r, 2).includes('state:building'));
});

test('S3: a second empty build marks the issue stuck, tells Tom, and the queue moves on', () => {
  const stuck = planned(2, { labels: ['state:building'], events: [label('state:building', 3, 'github-actions'), label('state:building', 4, 'github-actions')] });
  const r = decide(snap({ issues: [stuck, planned(3)] }));
  assert.equal(state(r, 2), 'stuck');
  assert.ok(added(r, 2).includes('state:stuck'));
  assert.match(comments(r, 2)[0], /@tomschenkjr .*ran twice/);
  assert.equal(r.decision.issue, 3);
});

test('S4: removing `agent` from an open draft PR keeps its issue in review; no retry', () => {
  const i = planned(69, { milestone: M2, labels: ['state:building'], events: [label('state:building', 3, 'github-actions')] });
  const r = decide(snap({ issues: [i], prs: [pr(93, [69], { draft: true, labels: ['no-agent'] })] }));
  assert.equal(state(r, 69), 'in-review');
  assert.notEqual(r.decision.issue, 69);
  assert.deepEqual(comments(r, 69), []);
});

test('S5: a draft PR does not block an approved issue', () => {
  const r = decide(snap({ issues: [planned(4), planned(69, { milestone: M2 })], prs: [pr(93, [69], { draft: true })] }));
  assert.equal(r.decision.issue, 4);
});

test('S6: a ready agent PR blocks the next build', () => {
  const r = decide(snap({ issues: [planned(1), planned(2)], prs: [pr(50, [1])] }));
  assert.equal(r.decision.action, 'wait');
  assert.match(r.decision.reason, /PR #50/);
});

test('S7: a ready PR on hold stops blocking; its issue stays in review', () => {
  const r = decide(snap({ issues: [planned(1), planned(2)], prs: [pr(50, [1], { labels: ['agent', 'on-hold'] })] }));
  assert.equal(state(r, 1), 'in-review');
  assert.equal(r.decision.issue, 2);
});

test('S8: a milestone whose open issues are all on hold no longer holds up the next one', () => {
  const r = decide(snap({ issues: [planned(1, { labels: ['on-hold'] }), planned(5, { milestone: M2 })] }));
  assert.equal(r.decision.issue, 5);
});

test('S9: an approved expedite issue builds ahead of milestone order', () => {
  const r = decide(snap({ issues: [planned(1), planned(7, { milestone: M3, labels: ['expedite'] })] }));
  assert.equal(r.decision.issue, 7);
  assert.match(r.decision.reason, /expedited/);
});

test('S10: an unapproved expedite issue waits, and the status says so', () => {
  const r = decide(snap({ issues: [planned(1), planned(7, { milestone: M3, approved: false, labels: ['expedite'] })] }));
  assert.equal(r.decision.issue, 1);
  assert.match(r.decision.reason, /Expedite #7 is waiting for your approval/);
});

test('S11: editing an issue after approval sends it back for a new plan', () => {
  const i = { ...planned(2), lastEditedAt: T(3), editor: 'someone' };
  const r = decide(snap({ issues: [i] }));
  assert.equal(state(r, 2), 'needs-plan');
  assert.equal(r.decision.action, 'wait');
});

test('S12: a linked PR closed without merging needs approval again, with a note', () => {
  const r = decide(snap({ issues: [planned(2)], prs: [pr(51, [2], { state: 'CLOSED', closedAt: T(6) })] }));
  assert.equal(state(r, 2), 'needs-approval');
  assert.notEqual(r.decision.action, 'build');
  assert.match(comments(r, 2)[0], /@tomschenkjr PR #51 was closed without merging/);
  assert.ok(removed(r, 2).includes('approved')); // so adding it again is a fresh approval
  // Re-approving after the close makes it buildable again.
  const again = planned(2, { events: [label('approved', 7)] });
  const r2 = decide(snap({ issues: [again], prs: [pr(51, [2], { state: 'CLOSED', closedAt: T(6) })] }));
  assert.equal(r2.decision.issue, 2);
});

test('S13: a person\'s PR that closes a queued issue puts it in review; the builder skips it', () => {
  const r = decide(snap({ issues: [planned(3), planned(4)], prs: [pr(60, [3], { labels: [], author: TOM })] }));
  assert.equal(state(r, 3), 'in-review');
  assert.equal(r.decision.action, 'wait');
  assert.match(r.decision.reason, /PR #60/);
});

test('S14: a state label set by hand is put right, once, with a comment', () => {
  const i = planned(2, { labels: ['state:stuck'], events: [label('state:stuck', 3)] });
  const r = decide(snap({ issues: [i] }));
  assert.ok(removed(r, 2).includes('state:stuck'));
  assert.match(comments(r, 2)[0], /changed `state:stuck` back/);
  const said = { ...i, comments: [...i.comments, bot(r.actions.find((a) => a.type === 'comment').body, 11)] };
  assert.deepEqual(comments(decide(snap({ issues: [said] })), 2), []);
});

test('S15: after missed runs, one run catches up from facts alone', () => {
  const stale = planned(2, { labels: ['state:needs-approval', 'in progress'], events: [label('state:needs-approval', 1, 'github-actions')] });
  const r = decide(snap({ issues: [stale, planned(3, { approved: false })], prs: [pr(40, [1], { state: 'MERGED' })] }));
  assert.equal(r.decision.issue, 2);
  assert.ok(removed(r, 2).includes('in progress'));
  assert.deepEqual(comments(r, 2), []); // bot-set labels are corrected silently
  assert.ok(added(r, 3).includes('state:needs-approval'));
});

test('S16: `retry` on a stuck issue queues it again and is removed', () => {
  const i = planned(2, { labels: ['state:stuck', 'retry'], events: [label('state:building', 3, 'github-actions'), label('state:building', 4, 'github-actions'), label('retry', 8)] });
  const r = decide(snap({ issues: [i] }));
  assert.equal(r.decision.issue, 2);
  assert.ok(removed(r, 2).includes('retry'));
});

test('S17: a PR QA hands to Tom shows under "Waiting on you"', () => {
  const r = decide(snap({ issues: [planned(2)], prs: [pr(52, [2], { labels: ['agent', 'qa:needs-tom'] })] }));
  assert.match(r.status, /### Waiting on you\n(.*\n)*- PR #52 PR 52: review \(qa:needs-tom\)/);
});

test('S18: an issue waits for the issues it depends on', () => {
  const r = decide(snap({ issues: [planned(2, { plan: '\n<!-- agent:depends-on=9 -->' }), issue(9, { milestone: M2 })] }));
  assert.equal(r.decision.action, 'wait');
  assert.match(r.decision.reason, /#2 to wait for #9/);
  const done = decide(snap({ issues: [planned(2, { plan: '\n<!-- agent:depends-on=9 -->' })] }));
  assert.equal(done.decision.issue, 2); // #9 closed: not among the open issues
});

test('S19: a milestone left with only held work gets one move proposal per issue', () => {
  const held = planned(69, { milestone: M2, labels: ['on-hold'] });
  const r = decide(snap({ issues: [held, planned(29, { milestone: M3, approved: false })] }));
  const [body] = comments(r, 69);
  assert.match(body, /agent:milestone-review from=v0\.9\.0 to=v0\.10\.0/);
  assert.match(body, /@tomschenkjr Every open issue left in \*\*v0\.9\.0 - hosted MCP\*\*/);
  const asked = { ...held, comments: [...held.comments, bot(body, 11)] };
  assert.deepEqual(comments(decide(snap({ issues: [asked] })), 69), []);
});

test('S20: a proposal waits on Tom until the issue moves or someone replies', () => {
  const body = '<!-- agent:pipeline key=milestone-review-2 -->\n<!-- agent:milestone-review from=v0.9.0 to=v0.10.0 -->\nMove it?';
  const pending = planned(69, { milestone: M2, labels: ['on-hold'], comments: [bot(body, 11)] });
  assert.match(decide(snap({ issues: [pending], now: T(12) })).status, /#69 Issue 69: milestone move proposed/);
  const moved = { ...pending, milestone: M3 };
  assert.doesNotMatch(decide(snap({ issues: [moved], now: T(12) })).status, /milestone move proposed/);
  const replied = { ...pending, comments: [...pending.comments, human('yes', 12)] };
  assert.doesNotMatch(decide(snap({ issues: [replied], now: T(13) })).status, /milestone move proposed/);
});

test('questions: unanswered questions wait for answers; an answer sends it back to the planner', () => {
  const asked = planned(2, { approved: false, plan: '\n<!-- agent:questions -->' });
  assert.equal(deriveIssue(asked, snap()).state, 'needs-info');
  const answered = { ...asked, comments: [...asked.comments, human('Use the default spot.', 3)] };
  assert.equal(deriveIssue(answered, snap()).state, 'needs-plan');
  const builderAsked = planned(2, { comments: [{ ...bot('<!-- agent:questions -->\n1. Which spot?', 4), author: 'claude' }] });
  assert.equal(deriveIssue(builderAsked, snap()).state, 'needs-info');
});

test('trust: issues from others need `accepted` from an approver; `no-agent` is left alone', () => {
  const stranger = issue(2, { author: 'someone', milestone: M1 });
  assert.equal(deriveIssue(stranger, snap()).state, null);
  const acceptedBySelf = { ...stranger, labels: ['accepted'], events: [label('accepted', 1, 'someone')] };
  assert.equal(deriveIssue(acceptedBySelf, snap()).state, null);
  const accepted = { ...stranger, labels: ['accepted'], events: [label('accepted', 1)] };
  assert.equal(deriveIssue(accepted, snap()).state, 'needs-plan');
  const r = decide(snap({ issues: [planned(3, { labels: ['no-agent', 'state:queued'] })] }));
  assert.ok(removed(r, 3).includes('state:queued'));
  assert.equal(r.decision.action, 'idle');
});

test('the planner\'s own split issues are trusted; the planning log is not part of the pipeline', () => {
  assert.equal(deriveIssue(planned(73, { labels: [] }), snap()).state, 'queued');
  const split = { ...planned(73), author: 'github-actions' };
  assert.equal(deriveIssue(split, snap()).state, 'queued');
  assert.equal(deriveIssue({ ...split, labels: ['planning', 'approved'] }, snap()).state, null);
});

test('only milestones with closed issues and none open are ready to release', () => {
  const r = decide(snap({ milestones: [ms(1, 'v0.8.1 - fixes', 0, 3), ms(9, 'v1.0.0', 0, 0)] }));
  assert.match(r.status, /- v0\.8\.1 - fixes: every issue closed/);
  assert.doesNotMatch(r.status, /v1\.0\.0: every issue closed/);
});

test('approval only counts after the latest plan, and only from an approver', () => {
  const stale = planned(2, { comments: [], events: [] });
  stale.comments = [bot('<!-- agent:planner -->\n### Plan', 1, 5)]; // plan revised at hour 5, after approval at 2
  stale.events = [label('approved', 2)];
  assert.equal(deriveIssue(stale, snap()).state, 'needs-approval');
  assert.ok(removed(decide(snap({ issues: [stale] })), 2).includes('approved'));
  const byOther = planned(2, { events: [] });
  byOther.events = [label('approved', 3, 'someone')];
  assert.equal(deriveIssue(byOther, snap()).state, 'needs-approval');
});

test('normalize: GraphQL nodes become the snapshot shape, bots marked, status issue set apart', async () => {
  const { normalize } = await import('../../.github/agents/pipeline/github.mjs');
  const actor = (login, bot = false) => ({ login, __typename: bot ? 'Bot' : 'User' });
  const issueNode = (number, labels) => ({
    id: `I_${number}`, number, title: `Issue ${number}`, lastEditedAt: null, author: actor(TOM), editor: null,
    labels: { nodes: labels.map((name) => ({ name })) }, milestone: { number: 1, title: 'v0.8.1 - fixes' },
    comments: { nodes: [{ author: actor('github-actions', true), createdAt: T(1), updatedAt: T(1), body: '<!-- agent:planner -->' }] },
    timelineItems: { nodes: [{ __typename: 'LabeledEvent', createdAt: T(2), actor: actor(TOM), label: { name: 'approved' } }, { __typename: 'LabeledEvent', createdAt: T(3), actor: null, label: null }] },
  });
  const prNode = { number: 40, title: 'PR', state: 'OPEN', isDraft: true, createdAt: T(5), closedAt: null, author: actor('claude', true), labels: { nodes: [{ name: 'agent' }] }, closingIssuesReferences: { nodes: [{ number: 2 }] } };
  const { snapshot, statusIssue, labels } = normalize({
    issueNodes: [issueNode(2, ['approved']), issueNode(99, ['agent-status'])],
    repo: { open: { nodes: [prNode] }, recent: { nodes: [prNode] }, milestones: { nodes: [{ number: 1, title: 'v0.8.1 - fixes', open: { totalCount: 1 }, closed: { totalCount: 0 } }] }, labels: { nodes: [{ name: 'approved' }] } },
    approvers: [TOM], now: T(10),
  });
  assert.equal(statusIssue.number, 99);
  assert.deepEqual(snapshot.issues.map((i) => i.number), [2]);
  assert.equal(snapshot.issues[0].comments[0].bot, true);
  assert.equal(snapshot.issues[0].events.length, 1);
  assert.deepEqual(snapshot.prs, [{ number: 40, title: 'PR', state: 'OPEN', draft: true, createdAt: T(5), closedAt: null, author: 'claude', labels: ['agent'], closes: [2] }]);
  assert.deepEqual(labels, ['approved']);
  assert.equal(decide(snapshot).derived[0].state, 'in-review');
});

test('--no-pick refreshes labels and status but never starts a build', () => {
  const r = decide(snap({ issues: [planned(2)] }), { pick: false });
  assert.equal(r.decision.action, 'wait');
  assert.ok(!added(r, 2).includes('state:building'));
  assert.ok(added(r, 2).includes('state:queued'));
});

test('a current approval is left alone', () => {
  const r = decide(snap({ issues: [planned(2)] }));
  assert.ok(!removed(r, 2).includes('approved'));
});

test('S21: an unapproved plan doesn\'t hold up approved work in a later milestone', () => {
  const r = decide(snap({ issues: [planned(29, { milestone: M2, approved: false }), planned(70, { milestone: M3 })] }));
  assert.equal(r.decision.issue, 70);
  assert.match(r.decision.reason, /Building #70 from v0\.10\.0 - playlists\. Skipped: v0\.9\.0 - hosted MCP is waiting on your approval on #29\./);
});

test('S22: after three days unapproved, one proposal to approve, hold, close or move it', () => {
  const fresh = decide(snap({ issues: [planned(29, { milestone: M2, approved: false })], now: T(48) }));
  assert.deepEqual(comments(fresh, 29), []);
  const old = planned(29, { milestone: M2, approved: false });
  const r = decide(snap({ issues: [old], now: T(80) }));
  const [body] = comments(r, 29);
  assert.match(body, /agent:milestone-review from=v0\.9\.0 to=v0\.10\.0/);
  assert.match(body, /@tomschenkjr This plan has waited three days for approval/);
  const asked = { ...old, comments: [...old.comments, bot(body, 81)] };
  assert.deepEqual(comments(decide(snap({ issues: [asked], now: T(90) })), 29), []);
});
