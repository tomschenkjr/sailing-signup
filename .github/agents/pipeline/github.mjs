// GitHub I/O for the agent pipeline: read one snapshot (GraphQL, one paged query), apply the
// decision's actions (REST). The decision logic itself lives in core.mjs and touches no network.
import { LABELS } from './core.mjs';

const API = process.env.GITHUB_API_URL ?? 'https://api.github.com';
const GRAPHQL = process.env.GITHUB_GRAPHQL_URL ?? `${API}/graphql`;
const envToken = () => process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? (() => { throw new Error('GH_TOKEN is not set'); })();
const headers = (token) => ({ authorization: `Bearer ${token ?? envToken()}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'x-github-api-version': '2022-11-28' });

async function request(url, init, token, attempt = 1) {
  const res = await fetch(url, { ...init, headers: headers(token) });
  if (res.status >= 500 && attempt < 3) return request(url, init, token, attempt + 1);
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) throw Object.assign(new Error(`${init.method ?? 'GET'} ${url} → ${res.status} ${json?.message ?? text}`), { status: res.status });
  return json;
}
/** REST call. `token` overrides GH_TOKEN (the project status job uses a personal token for Projects). */
export const rest = (method, path, body, { token } = {}) => request(`${API}${path}`, { method, body: body && JSON.stringify(body) }, token);
export async function graphql(query, variables, { token } = {}) {
  const json = await request(GRAPHQL, { method: 'POST', body: JSON.stringify({ query, variables }) }, token);
  if (json.errors?.length) throw new Error(`GraphQL: ${json.errors.map((e) => e.message).join('; ')}`);
  return json.data;
}
/** Downloads a file (e.g. an artifact zip) to bytes; redirects to storage drop the auth header. */
export async function download(path, { token } = {}) {
  const res = await fetch(`${API}${path}`, { headers: headers(token), redirect: 'follow' });
  if (!res.ok) throw Object.assign(new Error(`GET ${path} → ${res.status}`), { status: res.status });
  return Buffer.from(await res.arrayBuffer());
}

const ACTOR = 'login __typename';
const ISSUES = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    issues(states: OPEN, first: 40, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id number title lastEditedAt
        author { ${ACTOR} }
        editor { ${ACTOR} }
        labels(first: 50) { nodes { name } }
        milestone { number title }
        comments(last: 100) { nodes { author { ${ACTOR} } createdAt updatedAt body } }
        timelineItems(last: 100, itemTypes: [LABELED_EVENT, UNLABELED_EVENT]) {
          nodes {
            __typename
            ... on LabeledEvent { createdAt actor { ${ACTOR} } label { name } }
            ... on UnlabeledEvent { createdAt actor { ${ACTOR} } label { name } }
          }
        }
      }
    }
  }
}`;
const PR_FIELDS = `number title state isDraft createdAt closedAt author { ${ACTOR} }
  labels(first: 30) { nodes { name } } closingIssuesReferences(first: 10) { nodes { number } }`;
const REST_OF_REPO = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    open: pullRequests(states: OPEN, first: 100) { nodes { ${PR_FIELDS} } }
    recent: pullRequests(states: [CLOSED, MERGED], last: 50, orderBy: { field: UPDATED_AT, direction: ASC }) { nodes { ${PR_FIELDS} } }
    milestones(states: OPEN, first: 50) { nodes { number title open: issues(states: OPEN) { totalCount } closed: issues(states: CLOSED) { totalCount } } }
    labels(first: 100) { nodes { name } }
  }
}`;

const who = (a) => ({ login: a?.login ?? 'ghost', bot: a?.__typename === 'Bot' });

/** Turns raw GraphQL nodes into the snapshot shape core.mjs expects. Pure, so it is tested too. */
export function normalize({ issueNodes, repo, approvers, now }) {
  const issues = issueNodes.map((n) => ({
    id: n.id,
    number: n.number,
    title: n.title,
    author: who(n.author).login,
    labels: n.labels.nodes.map((l) => l.name),
    milestone: n.milestone ? { number: n.milestone.number, title: n.milestone.title } : null,
    lastEditedAt: n.lastEditedAt ?? null,
    editor: n.editor ? who(n.editor).login : null,
    comments: n.comments.nodes.map((c) => ({ author: who(c.author).login, bot: who(c.author).bot, createdAt: c.createdAt, updatedAt: c.updatedAt, body: c.body })),
    events: n.timelineItems.nodes.filter((e) => e.label).map((e) => ({
      type: e.__typename === 'LabeledEvent' ? 'labeled' : 'unlabeled',
      label: e.label.name, actor: who(e.actor).login, bot: who(e.actor).bot, at: e.createdAt,
    })),
  }));
  const seen = new Set();
  const prs = [...repo.open.nodes, ...repo.recent.nodes].filter((p) => !seen.has(p.number) && seen.add(p.number)).map((p) => ({
    number: p.number, title: p.title, state: p.state, draft: p.isDraft, createdAt: p.createdAt, closedAt: p.closedAt,
    author: who(p.author).login, labels: p.labels.nodes.map((l) => l.name), closes: p.closingIssuesReferences.nodes.map((i) => i.number),
  }));
  const milestones = repo.milestones.nodes.map((m) => ({ number: m.number, title: m.title, openIssues: m.open.totalCount, closedIssues: m.closed.totalCount }));
  const statusIssue = issues.find((i) => i.labels.includes('agent-status')) ?? null;
  return {
    snapshot: { now, approvers, issues: issues.filter((i) => i !== statusIssue), prs, milestones },
    statusIssue,
    labels: repo.labels.nodes.map((l) => l.name),
  };
}

export async function fetchSnapshot({ repo, approvers, now = new Date().toISOString() }) {
  const [owner, name] = repo.split('/');
  const issueNodes = [];
  let after = null;
  do {
    const page = (await graphql(ISSUES, { owner, name, after })).repository.issues;
    issueNodes.push(...page.nodes);
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  const rest_ = (await graphql(REST_OF_REPO, { owner, name })).repository;
  return normalize({ issueNodes, repo: rest_, approvers, now });
}

/** Applies a decision's actions. Removals go before additions, so a label removed and added again
 * gets a fresh `labeled` event (that is how build attempts are counted). */
export async function apply({ repo, actions, existingLabels, log = console.error }) {
  const missing = Object.keys(LABELS).filter((l) => !existingLabels.includes(l));
  for (const l of missing) {
    const [color, description] = LABELS[l];
    await rest('POST', `/repos/${repo}/labels`, { name: l, color, description }).catch((e) => { if (e.status !== 422) throw e; });
  }
  for (const a of actions) {
    if (a.type === 'labels') {
      for (const l of a.remove) {
        await rest('DELETE', `/repos/${repo}/issues/${a.issue}/labels/${encodeURIComponent(l)}`).catch((e) => { if (e.status !== 404) throw e; });
      }
      if (a.add.length) await rest('POST', `/repos/${repo}/issues/${a.issue}/labels`, { labels: a.add });
      log(`#${a.issue}: ${[...a.remove.map((l) => `-${l}`), ...a.add.map((l) => `+${l}`)].join(' ')}`);
    } else if (a.type === 'comment') {
      await rest('POST', `/repos/${repo}/issues/${a.issue}/comments`, { body: a.body });
      log(`#${a.issue}: commented`);
    }
  }
}

/** Creates or rewrites the pinned "Agent status" issue. Editing a body notifies nobody. */
export async function writeStatus({ repo, statusIssue, body, existingLabels }) {
  if (!existingLabels.includes('agent-status')) {
    const [color, description] = LABELS['agent-status'];
    await rest('POST', `/repos/${repo}/labels`, { name: 'agent-status', color, description }).catch((e) => { if (e.status !== 422) throw e; });
  }
  if (statusIssue) {
    await rest('PATCH', `/repos/${repo}/issues/${statusIssue.number}`, { body });
    return statusIssue.number;
  }
  const created = await rest('POST', `/repos/${repo}/issues`, { title: 'Agent status', body, labels: ['agent-status'] });
  await graphql('mutation($id: ID!) { pinIssue(input: { issueId: $id }) { issue { number } } }', { id: created.node_id })
    .catch((e) => console.error(`Couldn't pin the status issue (pin it by hand): ${e.message}`));
  return created.number;
}
