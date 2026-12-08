// The agent pipeline's decision logic, with no I/O: snapshot in, decision and actions out.
// Design: "Agent pipeline: states and transitions" (docs/agents.md links it). Every rule here is
// covered by a scenario in tests/agents/pipeline.test.mjs; change both together.
//
// A snapshot is what github.mjs reads from GitHub:
//   { now, approvers: [login], issues: [Issue], prs: [Pr], milestones: [{number, title, openIssues, closedIssues}] }
//   Issue: { number, title, author, labels: [name], milestone: {number, title} | null,
//            lastEditedAt, editor, comments: [Comment], events: [Event] }   (open issues only)
//   Comment: { author, bot, createdAt, updatedAt, body }   Event: { type: 'labeled'|'unlabeled', label, actor, bot, at }
//   Pr: { number, title, state: 'OPEN'|'CLOSED'|'MERGED', draft, labels, author, createdAt, closedAt, closes: [issue] }
// Logins are plain (`github-actions`, `claude`), with `bot` set for apps.

export const STATES = ['needs-plan', 'needs-info', 'needs-approval', 'queued', 'building', 'in-review', 'stuck'];
export const stateLabel = (s) => `state:${s}`;
export const STATE_LABELS = STATES.map(stateLabel);
export const LABELS = {
  'state:needs-plan': ['C5DEF5', 'Agent pipeline: the planner is writing or revising the plan'],
  'state:needs-info': ['FBCA04', 'Agent pipeline: waiting on answers to questions'],
  'state:needs-approval': ['FBCA04', 'Agent pipeline: plan ready; an approver adds approved'],
  'state:queued': ['BFD4F2', 'Agent pipeline: approved, waiting its turn'],
  'state:building': ['1D76DB', 'Agent pipeline: a builder run is working on it'],
  'state:in-review': ['5319E7', 'Agent pipeline: a PR is open for it'],
  'state:stuck': ['B60205', 'Agent pipeline: two builds produced nothing; add retry to try again'],
  retry: ['0E8A16', 'Approver: let the builder try a stuck issue again'],
  'on-hold': ['6A737D', 'Paused by a maintainer. Agents skip it'],
  expedite: ['D93F0B', 'Build next, ahead of milestone order. Still needs approved'],
};
// Labels the old picker set; the pipeline removes them once state labels take over.
const LEGACY = ['in progress', 'builder-stuck'];

const PLAN = '<!-- agent:planner -->';
const QUESTIONS = '<!-- agent:questions -->';
const key = (k) => `<!-- agent:pipeline key=${k} -->`;
const PLANNER = 'github-actions';

const byTime = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const latest = (xs) => xs.filter(Boolean).sort(byTime).at(-1) ?? null;
const version = (title) => {
  const m = /^v(\d+)\.(\d+)\.(\d+)/.exec(title ?? '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};
const vtag = (title) => `v${version(title).join('.')}`;
const cmpVersion = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** Works out one open issue's state from facts. Returns null state for issues outside the pipeline. */
export function deriveIssue(issue, snap) {
  const approvers = new Set(snap.approvers);
  const has = (l) => issue.labels.includes(l);
  const base = { number: issue.number, issue, held: has('on-hold'), expedite: has('expedite'), notes: [] };
  if (has('no-agent')) return { ...base, state: null, out: 'no-agent' };
  if (has('planning')) return { ...base, state: null, out: 'planning-log' };
  // Trusted: opened by an approver or by the planner (which splits approved work), or `accepted` by an approver.
  const acceptedBy = issue.events.some((e) => e.type === 'labeled' && e.label === 'accepted' && approvers.has(e.actor));
  const trusted = approvers.has(issue.author) || issue.author === PLANNER || (has('accepted') && acceptedBy);
  if (!trusted) return { ...base, state: null, out: 'not-accepted' };

  const linked = snap.prs.filter((p) => p.closes.includes(issue.number)).sort((a, b) => byTime(a.createdAt, b.createdAt));
  const openPrs = linked.filter((p) => p.state === 'OPEN');
  const pr = openPrs.at(-1) ?? null;
  const merged = linked.filter((p) => p.state === 'MERGED').at(-1) ?? null;
  const closedUnmerged = linked.filter((p) => p.state === 'CLOSED').sort((a, b) => byTime(a.closedAt, b.closedAt)).at(-1) ?? null;

  const plan = issue.comments
    .filter((c) => c.bot && c.author === PLANNER && c.body.startsWith(PLAN))
    .sort((a, b) => byTime(a.updatedAt, b.updatedAt)).at(-1) ?? null;
  const planAt = plan?.updatedAt ?? null;
  const dependsOn = (/<!-- agent:depends-on=([\d,\s]+) -->/.exec(plan?.body ?? '')?.[1] ?? '')
    .split(',').map((s) => Number(s.trim())).filter(Boolean);

  const byApprover = (label) => issue.events
    .filter((e) => e.type === 'labeled' && e.label === label && approvers.has(e.actor)).map((e) => e.at);
  const approvedAt = has('approved') ? latest(byApprover('approved')) : null;
  let approved = Boolean(approvedAt && planAt && approvedAt > planAt);
  const retryAt = latest(byApprover('retry'));
  const since = latest([approvedAt, retryAt]);
  const buildStarts = issue.events.filter((e) => e.type === 'labeled' && e.label === 'state:building' && e.bot);
  const attempts = since ? buildStarts.filter((e) => e.at > since).length : 0;
  const lastStart = latest(buildStarts.map((e) => e.at));

  const extra = { pr, openPrs, merged, closedUnmerged, plan, planAt, approvedAt, attempts, lastStart, dependsOn };
  const result = (state, more = {}) => ({ ...base, ...extra, approved, state, ...more });

  if (pr) return result('in-review');
  if (merged) return result('in-review', { mergedOpen: true });
  if (approved && closedUnmerged && closedUnmerged.closedAt > approvedAt) {
    approved = false;
    return result('needs-approval', { unmerged: closedUnmerged });
  }
  if (!plan) return result('needs-plan');
  if (issue.lastEditedAt && issue.lastEditedAt > planAt) return result('needs-plan', { staleBy: issue.editor });

  // Questions: the plan or a later builder comment carries the questions marker (or the legacy label).
  const asked = issue.comments.filter((c) => c.bot && c.body.includes(QUESTIONS)).map((c) => (c.body.startsWith(PLAN) ? c.updatedAt : c.createdAt));
  if (has('more info needed')) asked.push(planAt);
  const askedAt = latest(asked.filter((t) => t >= planAt));
  if (askedAt) {
    const answered = issue.comments.some((c) => !c.bot && c.createdAt > askedAt);
    return result(answered ? 'needs-plan' : 'needs-info');
  }
  if (!approved) return result('needs-approval');
  if (attempts >= 2) return result('stuck');
  return result('queued', { retrying: attempts === 1 });
}

const mention = (snap) => snap.approvers.map((a) => `@${a}`).join(' ');
const ref = (d) => `#${d.number}`;
const chicago = (iso) => new Date(iso).toLocaleString('en-US', {
  timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

/**
 * The whole decision for one run: corrected labels, notices, at most one issue to build, and the
 * status issue's body. Pure: the caller applies `actions` (or, in a dry run, only `status`).
 */
export function decide(snap, { runUrl = '', pick = true } = {}) {
  const actions = [];
  const derived = snap.issues.map((i) => deriveIssue(i, snap));
  const openNumbers = new Set(snap.issues.map((i) => i.number));
  const comment = (d, k, body) => {
    if (d.issue.comments.some((c) => c.body.includes(key(k)))) return; // said it once already
    actions.push({ type: 'comment', issue: d.number, body: `${key(k)}\n${body}` });
  };
  const setState = (d, state) => {
    const want = state ? stateLabel(state) : null;
    const remove = d.issue.labels.filter((l) => (STATE_LABELS.includes(l) && l !== want) || LEGACY.includes(l));
    const add = want && !d.issue.labels.includes(want) ? [want] : [];
    if (remove.length || add.length) actions.push({ type: 'labels', issue: d.number, add, remove });
  };

  for (const d of derived) {
    // Hand edits: a state label a person set is put right, once, with a word about why.
    const current = d.issue.labels.filter((l) => STATE_LABELS.includes(l));
    const want = d.state ? stateLabel(d.state) : null;
    const humanSet = current.filter((l) => l !== want).map((l) => d.issue.events.filter((e) => e.type === 'labeled' && e.label === l).at(-1)).filter((e) => e && !e.bot);
    for (const e of humanSet) {
      comment(d, `corrected-${e.label}-${e.at}`, `The pipeline sets \`state:\` labels from the facts, so it changed \`${e.label}\` back to \`${want ?? 'no state'}\`. To steer it, use \`approved\`, \`on-hold\`, \`expedite\`, \`retry\` or \`no-agent\`.`);
    }
    setState(d, d.state);
    // An `approved` that no longer counts (plan changed, PR closed unmerged, or added by someone who
    // isn't an approver) comes off, so adding it again is a fresh approval.
    if (d.state === 'needs-approval' && d.issue.labels.includes('approved')) {
      actions.push({ type: 'labels', issue: d.number, add: [], remove: ['approved'] });
    }
    if (d.issue.labels.includes('retry')) actions.push({ type: 'labels', issue: d.number, add: [], remove: ['retry'] });

    if (d.state === 'stuck') {
      comment(d, `stuck-${d.lastStart}`, `${mention(snap)} The builder ran twice on this issue and produced neither a PR nor a question, so it's marked \`state:stuck\` and the queue has moved on. The failed runs are under *Agent - build next issue* in the Actions tab${runUrl ? ` (noticed by ${runUrl})` : ''}. Add \`retry\` to try again, \`on-hold\` to park it, or \`no-agent\` to take it by hand.`);
      const days = (Date.parse(snap.now) - Date.parse(d.lastStart)) / 864e5;
      if (days >= 7) comment(d, `stuck-week-${d.lastStart}`, `${mention(snap)} This issue has been stuck for a week. Hold it (\`on-hold\`), move it to a later milestone, or close it?`);
    }
    if (d.state === 'queued' && d.retrying) {
      comment(d, `retry-${d.lastStart}`, 'The last builder run ended without a PR or a question. It will be tried once more; a second miss marks it `state:stuck`.');
    }
    if (d.unmerged) {
      comment(d, `unmerged-${d.unmerged.number}`, `${mention(snap)} PR #${d.unmerged.number} was closed without merging, so this issue needs approval again before it's rebuilt. The pipeline took \`approved\` off; add it again to rebuild as planned, or comment what should change.`);
    }
    if (d.openPrs?.length > 1) {
      comment(d, `several-${d.openPrs.map((p) => p.number).join('-')}`, `Several open PRs close this issue (${d.openPrs.map((p) => `#${p.number}`).join(', ')}). The pipeline follows the newest, #${d.pr.number}.`);
    }
  }

  // Milestone review: a milestone whose open issues are all held, stuck or human-owned can't ship.
  const versioned = snap.milestones.filter((m) => version(m.title)).sort((a, b) => cmpVersion(version(a.title), version(b.title)));
  const parked = (d) => d.held || d.state === 'stuck' || d.out === 'no-agent';
  for (const [i, m] of versioned.entries()) {
    const members = derived.filter((d) => d.issue.milestone?.number === m.number);
    if (!members.length || !members.every(parked)) continue;
    const next = versioned.at(i + 1);
    for (const d of members) {
      comment(d, `milestone-review-${m.number}`, `<!-- agent:milestone-review from=${vtag(m.title)} to=${next ? vtag(next.title) : 'new'} -->\n${mention(snap)} Every open issue left in **${m.title}** is on hold, stuck or taken by hand, so the milestone can't be released. Move this issue to **${next?.title ?? 'a new later milestone'}** so ${m.title} can close? Move it in the sidebar, or reply \`yes\` and the planner will move it.`);
    }
  }

  // A plan left unapproved for 3 days: ask once whether to approve, hold, close or move it.
  for (const [i, m] of versioned.entries()) {
    const next = versioned.at(i + 1);
    for (const d of derived.filter((x) => x.issue.milestone?.number === m.number && x.state === 'needs-approval' && !x.held && x.planAt)) {
      if (Date.parse(snap.now) - Date.parse(d.planAt) < 3 * 864e5) continue;
      comment(d, `unapproved-${d.planAt}`, `<!-- agent:milestone-review from=${vtag(m.title)} to=${next ? vtag(next.title) : 'new'} -->\n${mention(snap)} This plan has waited three days for approval, so the builder is working on later milestones and **${m.title}** can't be released yet. Add \`approved\` to build it, \`on-hold\` to park it, or close the issue if it's not wanted. Or reply \`yes\` and the planner will move it to **${next?.title ?? 'a new later milestone'}**.`);
    }
  }

  // What to build.
  const inPipeline = derived.filter((d) => d.state);
  const depsOpen = (d) => d.dependsOn.filter((n) => openNumbers.has(n));
  const ready = (d) => d.state === 'queued' && !d.held && depsOpen(d).length === 0;
  const pipelineIssue = new Set(inPipeline.map((d) => d.number));
  const blocking = snap.prs.filter((p) => p.state === 'OPEN' && !p.draft && !p.labels.includes('on-hold')
    && (p.labels.includes('agent') || p.closes.some((n) => pipelineIssue.has(n))))
    .sort((a, b) => a.number - b.number)[0];

  let decision;
  const build = (d, why) => {
    const queued = stateLabel('queued'), building = stateLabel('building');
    const pending = actions.find((a) => a.type === 'labels' && a.issue === d.number && a.add.includes(queued));
    if (pending) pending.add = pending.add.map((l) => (l === queued ? building : l));
    else actions.push({ type: 'labels', issue: d.number, add: [building], remove: d.issue.labels.includes(queued) ? [queued] : [] });
    return { action: 'build', issue: d.number, milestone: d.issue.milestone?.title ?? '', reason: why };
  };
  const expedites = inPipeline.filter((d) => d.expedite && !d.held).sort((a, b) => a.number - b.number);
  if (!pick) {
    decision = { action: 'wait', reason: 'Status refresh after a build; the next run picks.' };
  } else if (blocking) {
    decision = { action: 'wait', reason: `Waiting on review of PR #${blocking.number}.` };
  } else if (expedites.find(ready)) {
    const d = expedites.find(ready);
    decision = build(d, `Building expedited #${d.number} ahead of milestone order.`);
  } else {
    // Milestone order sets priority, not a gate: work still waiting on a plan, answers or approval
    // doesn't hold up approved work in later milestones (milestone review proposes moving it).
    const waiting = [];
    for (const m of versioned) {
      const active = inPipeline.filter((d) => d.issue.milestone?.number === m.number && !d.held && !['in-review', 'stuck'].includes(d.state));
      if (!active.length) continue; // settled: everything left is in review, held or stuck
      const pick = active.filter(ready).sort((a, b) => a.number - b.number)[0];
      if (pick) {
        decision = build(pick, `Building #${pick.number} from ${m.title}.${waiting.length ? ` Skipped: ${waiting.join('; ')}.` : ''}`);
        break;
      }
      const waits = [];
      const list = (s) => active.filter((d) => d.state === s).map(ref).join(', ');
      if (list('needs-plan')) waits.push(`a plan for ${list('needs-plan')}`);
      if (list('needs-info')) waits.push(`answers on ${list('needs-info')}`);
      if (list('needs-approval')) waits.push(`your approval on ${list('needs-approval')}`);
      const blocked = active.filter((d) => d.state === 'queued' && depsOpen(d).length);
      if (blocked.length) waits.push(blocked.map((d) => `${ref(d)} to wait for ${depsOpen(d).map((n) => `#${n}`).join(', ')}`).join('; '));
      waiting.push(`${m.title} is waiting on ${waits.join('; ') || 'nothing it can build'}`);
    }
    if (!decision && waiting.length) decision = { action: 'wait', milestone: '', reason: `Nothing is ready to build. ${waiting.join('; ')}.` };
    decision ??= { action: 'idle', reason: 'Nothing to build.' };
  }
  const waitingExpedite = expedites.filter((d) => d.state === 'needs-approval');
  if (waitingExpedite.length) decision.reason += ` Expedite ${waitingExpedite.map(ref).join(', ')} is waiting for your approval.`;
  decision.issue ??= '';
  decision.milestone ??= '';

  const shown = derived.map((d) => (decision.action === 'build' && d.number === decision.issue ? { ...d, state: 'building' } : d));
  const status = statusBody(snap, shown, decision, versioned);
  return { decision, actions, status, derived };
}

function statusBody(snap, derived, decision, versioned) {
  const line = (d, extra = '') => `- #${d.number} ${d.issue.title}${extra}`;
  const of = (pred) => derived.filter(pred).sort((a, b) => a.number - b.number);
  const reviews = snap.prs.filter((p) => p.state === 'OPEN' && !p.draft && p.labels.some((l) => l === 'qa:passed' || l === 'qa:needs-tom'));
  const proposals = of((d) => {
    const last = d.issue.comments.filter((c) => c.bot && c.body.includes('<!-- agent:milestone-review')).at(-1);
    const from = /agent:milestone-review from=(\S+)/.exec(last?.body ?? '')?.[1];
    return Boolean(last && d.issue.milestone?.title.startsWith(from) && !d.issue.comments.some((c) => !c.bot && c.createdAt > last.createdAt));
  });
  const waiting = [
    ...of((d) => d.state === 'needs-approval' && !d.held).map((d) => line(d, ': approve the plan')),
    ...of((d) => d.state === 'needs-info' && !d.held).map((d) => line(d, ': answer the questions')),
    ...reviews.map((p) => `- PR #${p.number} ${p.title}: review (${p.labels.find((l) => l.startsWith('qa:'))})`),
    ...of((d) => d.state === 'stuck' && !d.held).map((d) => line(d, ': stuck, add `retry`, `on-hold` or `no-agent`')),
    ...of((d) => d.mergedOpen).map((d) => line(d, ': its PR merged; close the issue')),
    ...proposals.map((d) => line(d, ': milestone move proposed')),
  ];
  const queued = of((d) => d.state === 'queued' && !d.held).sort((a, b) => {
    const va = version(a.issue.milestone?.title), vb = version(b.issue.milestone?.title);
    if (a.expedite !== b.expedite) return a.expedite ? -1 : 1;
    if (va && vb && cmpVersion(va, vb)) return cmpVersion(va, vb);
    return va && !vb ? -1 : !va && vb ? 1 : a.number - b.number;
  });
  const ms = (d) => (d.issue.milestone ? ` (${d.issue.milestone.title})` : ' (no milestone)');
  const section = (title, items) => [`### ${title}`, items.length ? items.join('\n') : '_None_', ''];
  const releasable = versioned.filter((m) => m.openIssues === 0 && m.closedIssues > 0);
  return [
    '# Agent status',
    '',
    `**Updated:** ${chicago(snap.now)} (Chicago)`,
    '',
    `**Decision:** ${decision.reason}`,
    '',
    '_Written by the agent pipeline whenever anything below changes; the hourly checks themselves are in the Actions tab. Don\'t edit this page by hand: the next change overwrites it._',
    '',
    ...section('Waiting on you', waiting),
    ...section('Building', of((d) => d.state === 'building').map((d) => line(d))),
    ...section('In review', of((d) => d.state === 'in-review').map((d) => line(d, d.pr ? `: PR #${d.pr.number}${d.pr.draft ? ' (draft)' : ''}` : ''))),
    ...section('Queued, in build order', queued.map((d) => line(d, `${ms(d)}${d.expedite ? ', expedite' : ''}`))),
    ...section('On hold', of((d) => d.held).map((d) => line(d))),
    ...section('Ready to release', releasable.map((m) => `- ${m.title}: every issue closed`)),
  ].join('\n');
}
