// One pipeline run: read GitHub, decide, apply, report. Replaces next-work.sh.
//
//   node .github/agents/pipeline/run.mjs            reconcile labels, post notices, pick
//   node .github/agents/pipeline/run.mjs --dry-run  change nothing; the status page lists what a real
//                                                   run would have done
//   node .github/agents/pipeline/run.mjs --no-pick  reconcile and refresh the status, never start a build
//
// Prints the status page (Markdown) to stdout; the workflow publishes it to the wiki. Logs go to stderr.
// Env: GH_TOKEN, REPO (owner/name), AGENT_APPROVERS (comma-separated, default tomschenkjr).
// Writes action=build|wait|idle and issue to $GITHUB_OUTPUT when set; the reason goes to the log.
import fs from 'node:fs';
import { decide } from './core.mjs';
import { apply, fetchSnapshot } from './github.mjs';

const dry = process.argv.includes('--dry-run');
const pick = !process.argv.includes('--no-pick');
const repo = process.env.REPO ?? process.env.GITHUB_REPOSITORY;
if (!repo) throw new Error('Set REPO=owner/name');
const approvers = (process.env.AGENT_APPROVERS || 'tomschenkjr').split(',').map((s) => s.trim()).filter(Boolean);
const runUrl = process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}` : '';

const { snapshot, labels } = await fetchSnapshot({ repo, approvers });
const { decision, actions, status } = decide(snapshot, { runUrl, pick });

const describe = (a) => (a.type === 'labels'
  ? `#${a.issue}: ${[...a.remove.map((l) => `remove \`${l}\``), ...a.add.map((l) => `add \`${l}\``)].join(', ')}`
  : `#${a.issue}: comment "${a.body.split('\n').slice(1).join(' ').slice(0, 120)}…"`);
let body = status;
if (dry) {
  const banner = [
    '> **Dry run.** Nothing was changed. A real run would have done:',
    ...(actions.length ? actions.map((a) => `> - ${describe(a)}`) : ['> - nothing']),
  ].join('\n');
  body = status.replace(/^(# Agent status\n)/, `$1\n${banner}\n`);
  if (decision.action === 'build') decision.action = 'wait', decision.reason = `Dry run: would build #${decision.issue}. ${decision.reason}`;
} else {
  await apply({ repo, actions, existingLabels: labels });
}

// Outputs: only values from a fixed set, so nothing read from GitHub reaches $GITHUB_OUTPUT.
const ACTIONS = new Set(['build', 'wait', 'idle']);
const action = ACTIONS.has(decision.action) ? decision.action : 'wait';
const issue = action === 'build' && Number.isSafeInteger(decision.issue) && decision.issue > 0 ? String(decision.issue) : '';
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `action=${action}\nissue=${issue}\n`);
// The reason and the changes go to the log and the status issue, not to files.
for (const a of actions) console.error(`${dry ? '(dry run) ' : ''}${describe(a)}`);
process.stdout.write(`${body}\n`);
console.error(`→ ${decision.action}: ${decision.reason}`);
