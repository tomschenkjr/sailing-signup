// Posts a daily status update to the GitHub Project that tracks this repo's agent work.
//
//   node .github/agents/pipeline/project-status.mjs [--dry-run]
//
// Env: GH_TOKEN (workflow token: repo reads), PROJECT_TOKEN (classic personal token with `project`,
// and `security_events` to read Dependabot alerts), REPO, AGENT_APPROVERS, AGENT_PROJECT_TITLE
// (default "<repo name> agents"), AGENT_PROJECT_OWNER (default the repo owner).
// The update covers: what shipped since the last update, what's blocked and how to unblock it,
// coverage changes, and open code-scanning and Dependabot alerts. `compose` is pure and tested.
import zlib from 'node:zlib';
import { decide } from './core.mjs';
import { download, fetchSnapshot, graphql, rest } from './github.mjs';

const DAY = 864e5;
const chicagoDay = (iso) => new Date(iso).toLocaleDateString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric' });
const ago = (iso, now) => {
  const d = Math.floor((Date.parse(now) - Date.parse(iso)) / DAY);
  return d <= 0 ? 'today' : d === 1 ? '1 day ago' : `${d} days ago`;
};
const pts = (now, then) => {
  if (now == null) return 'n/a';
  if (then == null) return `${now}%`;
  const diff = Math.round((now - then) * 10) / 10;
  return `${now}% (${diff > 0 ? '+' : ''}${diff === 0 ? 'no change' : `${diff} pts`})`;
};

/**
 * Builds the update. Inputs are plain data:
 *   now, since (last update time or null), merged [{number,title,mergedAt,url}], lastShipment (same or null),
 *   releases [{tag,publishedAt,url}], pipeline ({decision, derived} from core.decide), prs (snapshot PRs),
 *   failingOnMain [{workflow,url,at}], statusCheckedAt (status issue update time or null),
 *   coverage {now, then} (quality-report.json objects or null),
 *   codeql [{number, rule, severity, security, path, url}], dependabot ({alerts:[{severity,package,url}]} | {error})
 * Returns { status: ON_TRACK|AT_RISK|OFF_TRACK, body }.
 */
export function compose(x) {
  const { now } = x;
  const lines = [];
  let off = false, risk = false;

  // 1. Shipped
  lines.push(x.since ? `### Shipped since ${chicagoDay(x.since)}` : '### Shipped in the last day');
  if (x.merged.length || x.releases.length) {
    for (const r of x.releases) lines.push(`- Released [${r.tag}](${r.url}) on ${chicagoDay(r.publishedAt)}`);
    for (const p of x.merged) lines.push(`- [#${p.number}](${p.url}) ${p.title} (${chicagoDay(p.mergedAt)})`);
  } else if (x.lastShipment) {
    lines.push(`Nothing new. Last shipment: [#${x.lastShipment.number}](${x.lastShipment.url}) ${x.lastShipment.title}, merged ${chicagoDay(x.lastShipment.mergedAt)} (${ago(x.lastShipment.mergedAt, now)}).`);
  } else {
    lines.push('Nothing shipped yet.');
  }

  // 2. Blocked or stuck: why, and what to do
  const blocks = [];
  const { decision, derived } = x.pipeline;
  const live = derived.filter((d) => d.state && !d.held);
  for (const d of live.filter((d) => d.state === 'stuck')) {
    risk = true;
    blocks.push(`- **#${d.number} is stuck:** two builder runs produced neither a PR nor a question. → Check the failed *Agent - build next issue* runs, fix the cause, then add \`retry\` (or \`on-hold\` / \`no-agent\`).`);
  }
  for (const d of live.filter((d) => d.state === 'needs-approval')) {
    const old = d.planAt && Date.parse(now) - Date.parse(d.planAt) > 2 * DAY;
    if (old) risk = true;
    blocks.push(`- **#${d.number} needs your approval** (plan ${d.planAt ? `posted ${ago(d.planAt, now)}` : 'pending'})${d.unmerged ? `; its PR #${d.unmerged.number} was closed without merging` : ''}. → Read the plan and add \`approved\`.`);
  }
  for (const d of live.filter((d) => d.state === 'needs-info')) {
    blocks.push(`- **#${d.number} has questions for you.** → Answer them on the issue; the planner re-plans.`);
  }
  const reviewing = x.prs.filter((p) => p.state === 'OPEN' && !p.draft && !p.labels.includes('on-hold') && p.labels.some((l) => l === 'qa:passed' || l === 'qa:needs-tom'));
  for (const p of reviewing) {
    blocks.push(`- **PR #${p.number} is waiting for your review** (${p.labels.find((l) => l.startsWith('qa:'))}). → Review it and approve; the builder waits until it merges.`);
  }
  for (const d of live.filter((d) => d.mergedOpen)) blocks.push(`- **#${d.number}:** its PR merged but the issue is open. → Close the issue.`);
  for (const f of x.failingOnMain) {
    off = true;
    blocks.push(`- **${f.workflow} is failing on \`main\`** ([run](${f.url}), ${chicagoDay(f.at)}). → Fix it before merging more; agent PRs can't pass required checks while it fails.`);
  }
  if (!x.statusCheckedAt || Date.parse(now) - Date.parse(x.statusCheckedAt) > 2 * 3600e3) {
    off = true;
    blocks.push(`- **The pipeline hasn't run since ${x.statusCheckedAt ? chicagoDay(x.statusCheckedAt) : 'it was set up'}.** → Check *Agent - build next issue* is enabled, then run it by hand.`);
  }
  lines.push('', '### Blocked or stuck');
  if (decision.action === 'wait') lines.push(`The builder is waiting: ${decision.reason}`, '');
  lines.push(...(blocks.length ? blocks : ['Nothing is blocked.']));

  // 3. Coverage
  const c = x.coverage;
  lines.push('', `### Code coverage${c?.then ? ` (change since ${chicagoDay(c.thenAt)})` : ''}`);
  if (c?.now) {
    lines.push('| Area | Line coverage |', '|---|---|');
    lines.push(`| Web app | ${pts(c.now.areas?.web?.pct, c.then?.areas?.web?.pct)} |`);
    lines.push(`| Edge functions | ${pts(c.now.areas?.functions?.pct, c.then?.areas?.functions?.pct)} |`);
    lines.push(`| MCP server | ${pts(c.now.areas?.mcp?.pct, c.then?.areas?.mcp?.pct)} |`);
    if (c.now.rpc) lines.push(`| Database RPCs tested | ${pts(c.now.rpc.pct, c.then?.rpc?.pct)} |`);
  } else {
    lines.push('No coverage report from `main` yet. → Run the Quality workflow on `main`.');
  }

  // 4. Code quality and security
  lines.push('', '### Code quality and security');
  if (!x.codeql) lines.push("- **CodeQL alerts:** couldn't read them. → Check the workflow has `security-events: read`.");
  const sec = (x.codeql ?? []).filter((a) => a.security);
  const qual = (x.codeql ?? []).filter((a) => !a.security);
  const highSec = sec.filter((a) => ['critical', 'high'].includes(a.severity));
  if (highSec.length) off = true;
  else if (sec.length) risk = true;
  const listAlert = (a) => `  - [${a.rule}](${a.url}) (${a.severity}) in \`${a.path}\``;
  if (x.codeql) {
    lines.push(`- **CodeQL security alerts:** ${sec.length ? `${sec.length} open${highSec.length ? `, ${highSec.length} high or critical` : ''}` : 'none'}`);
    lines.push(...sec.slice(0, 5).map(listAlert));
    lines.push(`- **CodeQL quality alerts:** ${qual.length ? `${qual.length} open` : 'none'}`);
    lines.push(...qual.slice(0, 5).map(listAlert));
  }
  if (x.dependabot.error) {
    lines.push(`- **Dependabot alerts:** couldn't read them (${x.dependabot.error}). → Give the project token the \`security_events\` scope.`);
  } else {
    const dep = x.dependabot.alerts;
    const highDep = dep.filter((a) => ['critical', 'high'].includes(a.severity));
    if (highDep.length) off = true;
    else if (dep.length) risk = true;
    lines.push(`- **Dependabot alerts:** ${dep.length ? `${dep.length} open${highDep.length ? `, ${highDep.length} high or critical` : ''}` : 'none'}`);
    lines.push(...dep.slice(0, 5).map((a) => `  - [${a.package}](${a.url}) (${a.severity})`));
  }
  if (sec.length || x.dependabot.alerts?.length) lines.push('→ Fix or dismiss each alert with a reason; the QA agent flags new ones on PRs.');

  const status = off ? 'OFF_TRACK' : risk ? 'AT_RISK' : 'ON_TRACK';
  return { status, body: lines.join('\n') };
}

// ---------------------------------------------------------------- GitHub I/O
const FIND_PROJECT = `query($login: String!) {
  user(login: $login) { projectsV2(first: 50) { nodes { id number title } } }
}`;
const FIND_ORG_PROJECT = `query($login: String!) {
  organization(login: $login) { projectsV2(first: 50) { nodes { id number title } } }
}`;
const LAST_UPDATE = `query($id: ID!) {
  node(id: $id) { ... on ProjectV2 { statusUpdates(last: 1, orderBy: { field: CREATED_AT, direction: ASC }) { nodes { createdAt } } } }
}`;
const POST_UPDATE = `mutation($id: ID!, $body: String!, $status: ProjectV2StatusUpdateStatus!, $start: Date) {
  createProjectV2StatusUpdate(input: { projectId: $id, body: $body, status: $status, startDate: $start }) { statusUpdate { id } }
}`;

async function findProject({ owner, title, token }) {
  let nodes = [];
  try { nodes = (await graphql(FIND_PROJECT, { login: owner }, { token })).user?.projectsV2.nodes ?? []; } catch { /* maybe an org */ }
  if (!nodes.length) nodes = (await graphql(FIND_ORG_PROJECT, { login: owner }, { token }).catch(() => null))?.organization?.projectsV2.nodes ?? [];
  const p = nodes.find((n) => n.title.toLowerCase() === title.toLowerCase());
  if (!p) throw new Error(`No project titled "${title}" for ${owner}. Set AGENT_PROJECT_TITLE (or AGENT_PROJECT_OWNER).`);
  return p;
}

async function qualityReport(repo, runId) {
  const arts = await rest('GET', `/repos/${repo}/actions/runs/${runId}/artifacts`);
  const a = arts.artifacts.find((x) => x.name === 'quality-report' && !x.expired);
  if (!a) return null;
  const zip = await download(`/repos/${repo}/actions/artifacts/${a.id}/zip`);
  const file = readZipEntry(zip, 'quality-report.json');
  return file ? JSON.parse(file.toString('utf8')) : null;
}

/** Reads one file out of a zip held in memory (stored or deflated entries): no temp files, no unzip. */
export function readZipEntry(zip, name) {
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('Not a zip file');
  let at = zip.readUInt32LE(eocd + 16);
  for (let i = 0, n = zip.readUInt16LE(eocd + 10); i < n; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('Bad zip directory');
    const method = zip.readUInt16LE(at + 10), size = zip.readUInt32LE(at + 20);
    const nameLen = zip.readUInt16LE(at + 28), extra = zip.readUInt16LE(at + 30), comment = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    if (zip.toString('utf8', at + 46, at + 46 + nameLen) === name) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + size);
      if (method === 0) return data;
      if (method === 8) return zlib.inflateRawSync(data);
      throw new Error(`Unsupported zip compression ${method}`);
    }
    at += 46 + nameLen + extra + comment;
  }
  return null;
}

async function main() {
  const dry = process.argv.includes('--dry-run');
  const repo = process.env.REPO ?? process.env.GITHUB_REPOSITORY;
  const [owner, name] = repo.split('/');
  const projectToken = process.env.PROJECT_TOKEN;
  if (!projectToken && !dry) throw new Error('PROJECT_TOKEN is not set');
  const approvers = (process.env.AGENT_APPROVERS || 'tomschenkjr').split(',').map((s) => s.trim()).filter(Boolean);
  const now = new Date().toISOString();

  const project = projectToken ? await findProject({ owner: process.env.AGENT_PROJECT_OWNER || owner, title: process.env.AGENT_PROJECT_TITLE || `${name} agents`, token: projectToken }) : null;
  const since = project ? (await graphql(LAST_UPDATE, { id: project.id }, { token: projectToken }).catch(() => null))?.node?.statusUpdates?.nodes?.[0]?.createdAt ?? null : null;

  const closed = await rest('GET', `/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100`);
  const mergedAll = closed.filter((p) => p.merged_at).map((p) => ({ number: p.number, title: p.title, mergedAt: p.merged_at, url: p.html_url }))
    .sort((a, b) => (a.mergedAt < b.mergedAt ? 1 : -1));
  const cutoff = since ?? new Date(Date.parse(now) - DAY).toISOString();
  const merged = mergedAll.filter((p) => p.mergedAt > cutoff);
  const releases = (await rest('GET', `/repos/${repo}/releases?per_page=10`)).filter((r) => r.published_at > cutoff)
    .map((r) => ({ tag: r.tag_name, publishedAt: r.published_at, url: r.html_url }));

  const { snapshot } = await fetchSnapshot({ repo, approvers, now });
  const pipeline = decide(snapshot); // pure: nothing is applied, but the reason is what a pick would say

  const runs = (await rest('GET', `/repos/${repo}/actions/runs?branch=main&event=push&per_page=50`)).workflow_runs;
  const latestByWorkflow = new Map();
  for (const r of runs) if (r.status === 'completed' && !latestByWorkflow.has(r.name)) latestByWorkflow.set(r.name, r);
  const failingOnMain = [...latestByWorkflow.values()].filter((r) => r.conclusion === 'failure').map((r) => ({ workflow: r.name, url: r.html_url, at: r.created_at }));

  const qRuns = (await rest('GET', `/repos/${repo}/actions/workflows/quality.yml/runs?branch=main&status=success&per_page=50`)).workflow_runs;
  const nowRun = qRuns[0];
  const thenRun = qRuns.find((r) => r.created_at <= cutoff);
  const coverage = nowRun ? { now: await qualityReport(repo, nowRun.id).catch(() => null), then: thenRun ? await qualityReport(repo, thenRun.id).catch(() => null) : null, thenAt: thenRun?.created_at } : null;

  const codeql = (await rest('GET', `/repos/${repo}/code-scanning/alerts?state=open&per_page=100`).catch(() => null))?.map((a) => ({
    number: a.number, rule: a.rule.description || a.rule.id, security: Boolean(a.rule.security_severity_level),
    severity: a.rule.security_severity_level || a.rule.severity, path: a.most_recent_instance?.location?.path ?? '', url: a.html_url,
  })) ?? null;
  let dependabot;
  try {
    const alerts = await rest('GET', `/repos/${repo}/dependabot/alerts?state=open&per_page=100`, undefined, { token: projectToken });
    dependabot = { alerts: alerts.map((a) => ({ severity: a.security_advisory?.severity ?? a.security_vulnerability?.severity, package: a.dependency?.package?.name, url: a.html_url })) };
  } catch (e) {
    dependabot = { error: e.status === 403 || e.status === 401 ? 'no permission' : e.status === 404 ? 'not enabled' : 'request failed' };
  }

  const { status, body } = compose({
    now, since, merged, lastShipment: mergedAll[0] ?? null, releases, pipeline, prs: snapshot.prs,
    failingOnMain, statusCheckedAt: (await rest('GET', `/repos/${repo}/actions/workflows/agent-build.yml/runs?status=completed&per_page=1`)).workflow_runs[0]?.created_at ?? null,
    coverage, codeql, dependabot,
  });
  // The update is printed to the run log, not written to files: it holds text read from GitHub.
  console.log(`${status}${dry ? ' (dry run, not posted)' : ''}\n\n${body}`);
  if (dry) return;
  await graphql(POST_UPDATE, { id: project.id, body, status, start: now.slice(0, 10) }, { token: projectToken });
  console.error(`Posted a ${status} status update to project #${project.number}.`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
