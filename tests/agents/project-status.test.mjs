// Tests for the daily project status update (.github/agents/pipeline/project-status.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compose } from '../../.github/agents/pipeline/project-status.mjs';

const NOW = '2026-12-08T13:17:00Z';
const pipe = (derived = [], decision = { action: 'idle', reason: 'Nothing to build.' }) => ({ derived, decision });
const base = (o = {}) => ({
  now: NOW, since: '2026-12-07T13:17:00Z', merged: [], releases: [], lastShipment: null, pipeline: pipe(), prs: [],
  failingOnMain: [], statusCheckedAt: '2026-12-08T13:00:00Z', coverage: null, codeql: [], dependabot: { alerts: [] }, ...o,
});
const d = (number, state, o = {}) => ({ number, state, held: false, issue: { title: `Issue ${number}` }, ...o });

test('nothing shipped: reminds of the last shipment and when', () => {
  const { body, status } = compose(base({ lastShipment: { number: 96, title: 'Queue controls', mergedAt: '2026-12-07T05:39:00Z', url: 'u' } }));
  assert.match(body, /### Shipped since Dec 7\nNothing new\. Last shipment: \[#96\]\(u\) Queue controls, merged Dec 6 \(1 day ago\)\./);
  assert.equal(status, 'ON_TRACK');
});

test('shipped: lists merged PRs and releases', () => {
  const { body } = compose(base({ merged: [{ number: 97, title: 'Pipeline', mergedAt: '2026-12-07T21:50:00Z', url: 'p' }], releases: [{ tag: 'v0.8.1', publishedAt: '2026-12-07T22:00:00Z', url: 'r' }] }));
  assert.match(body, /- Released \[v0\.8\.1\]\(r\) on Dec 7\n- \[#97\]\(p\) Pipeline \(Dec 7\)/);
});

test('blockers say why and what to do; old approvals and stuck issues put it at risk', () => {
  const derived = [
    d(29, 'needs-approval', { planAt: '2026-12-04T00:00:00Z' }),
    d(5, 'stuck'),
    d(6, 'needs-info'),
    d(7, 'needs-approval', { held: true }),
  ];
  const { body, status } = compose(base({ pipeline: pipe(derived, { action: 'wait', reason: 'v0.10.0 is waiting on your approval on #29.' }) }));
  assert.match(body, /The builder is waiting: v0\.10\.0 is waiting on your approval on #29\./);
  assert.match(body, /\*\*#29 needs your approval\*\* \(plan posted 4 days ago\)\. → Read the plan and add `approved`\./);
  assert.match(body, /\*\*#5 is stuck:\*\*.*add `retry`/);
  assert.match(body, /\*\*#6 has questions for you\.\*\*/);
  assert.doesNotMatch(body, /#7/); // on hold: not a blocker
  assert.equal(status, 'AT_RISK');
});

test('a PR waiting on review is a blocker with the action to take', () => {
  const { body } = compose(base({ prs: [{ number: 52, state: 'OPEN', draft: false, labels: ['agent', 'qa:passed'] }] }));
  assert.match(body, /PR #52 is waiting for your review\*\* \(qa:passed\)\. → Review it and approve/);
});

test('failing CI on main or a stalled pipeline is off track', () => {
  const failing = compose(base({ failingOnMain: [{ workflow: 'Deploy web', url: 'x', at: '2026-12-08T10:00:00Z' }] }));
  assert.equal(failing.status, 'OFF_TRACK');
  assert.match(failing.body, /Deploy web is failing on `main`/);
  const stale = compose(base({ statusCheckedAt: '2026-12-08T09:00:00Z' }));
  assert.equal(stale.status, 'OFF_TRACK');
  assert.match(stale.body, /pipeline hasn't run since Dec 8/);
});

test('coverage shows each area with its change', () => {
  const report = (web, rpc) => ({ areas: { web: { pct: web }, functions: { pct: 55.9 }, mcp: { pct: 0 } }, rpc: { pct: rpc } });
  const { body } = compose(base({ coverage: { now: report(5.1, 92.6), then: report(3.4, 92.6), thenAt: '2026-12-07T12:00:00Z' } }));
  assert.match(body, /### Code coverage \(change since Dec 7\)/);
  assert.match(body, /\| Web app \| 5\.1% \(\+1\.7 pts\) \|/);
  assert.match(body, /\| Database RPCs tested \| 92\.6% \(no change\) \|/);
  assert.match(compose(base()).body, /No coverage report from `main` yet/);
});

test('alerts: high security alerts are off track, others at risk; quality alerts are listed', () => {
  const alert = (severity, security = true) => ({ number: 1, rule: 'Network data written to file', security, severity, path: 'run.mjs', url: 'a' });
  const high = compose(base({ codeql: [alert('high')] }));
  assert.equal(high.status, 'OFF_TRACK');
  assert.match(high.body, /\*\*CodeQL security alerts:\*\* 1 open, 1 high or critical/);
  assert.equal(compose(base({ codeql: [alert('medium')] })).status, 'AT_RISK');
  const quality = compose(base({ codeql: [alert('warning', false)] }));
  assert.equal(quality.status, 'ON_TRACK');
  assert.match(quality.body, /\*\*CodeQL quality alerts:\*\* 1 open\n  - \[Network data written to file\]\(a\) \(warning\) in `run\.mjs`/);
  assert.match(compose(base({ dependabot: { error: 'no permission' } })).body, /couldn't read them \(no permission\)/);
  assert.equal(compose(base({ dependabot: { alerts: [{ severity: 'critical', package: 'vite', url: 'v' }] } })).status, 'OFF_TRACK');
});

test('unreadable CodeQL alerts are reported, not shown as none', () => {
  assert.match(compose(base({ codeql: null })).body, /CodeQL alerts:\*\* couldn't read them/);
});

test('readZipEntry reads a deflated or stored file from a zip in memory', async () => {
  const { readZipEntry } = await import('../../.github/agents/pipeline/project-status.mjs');
  const deflated = Buffer.from('UEsDBAoAAgAAACmUh10gMDo2BgAAAAYAAAAJABwAb3RoZXIudHh0VVQJAANNUBdrTVAXa3V4CwABBAAAAAAEAAAAAGhlbGxvClBLAwQUAAIACAAplIddPVpKbCgAAAAwAAAAEwAcAHF1YWxpdHktcmVwb3J0Lmpzb25VVAkAA01QF2tNUBdrdXgLAAEEAAAAAAQAAAAAq1ZKLEpNLFayqlYqT00CUQXJJUpWxnomtbU6SkUFyXAhSyM9s9paAFBLAQIeAwoAAgAAACmUh10gMDo2BgAAAAYAAAAJABgAAAAAAAEAAACkgQAAAABvdGhlci50eHRVVAUAA01QF2t1eAsAAQQAAAAABAAAAABQSwECHgMUAAIACAAplIddPVpKbCgAAAAwAAAAEwAYAAAAAAABAAAApIFJAAAAcXVhbGl0eS1yZXBvcnQuanNvblVUBQADTVAXa3V4CwABBAAAAAAEAAAAAFBLBQYAAAAAAgACAKgAAAC+AAAAAAA=', 'base64');
  const stored = Buffer.from('UEsDBAoAAAAAACmUh109WkpsMAAAADAAAAATABwAcXVhbGl0eS1yZXBvcnQuanNvblVUCQADTVAXa01QF2t1eAsAAQQAAAAABAAAAAB7ImFyZWFzIjp7IndlYiI6eyJwY3QiOjMuNH19LCJycGMiOnsicGN0Ijo5Mi42fX1QSwECHgMKAAAAAAAplIddPVpKbDAAAAAwAAAAEwAYAAAAAAAAAAAApIEAAAAAcXVhbGl0eS1yZXBvcnQuanNvblVUBQADTVAXa3V4CwABBAAAAAAEAAAAAFBLBQYAAAAAAQABAFkAAAB9AAAAAAA=', 'base64');
  for (const zip of [deflated, stored]) {
    assert.deepEqual(JSON.parse(readZipEntry(zip, 'quality-report.json').toString()), { areas: { web: { pct: 3.4 } }, rpc: { pct: 92.6 } });
  }
  assert.equal(readZipEntry(deflated, 'missing.json'), null);
  assert.throws(() => readZipEntry(Buffer.from('not a zip'), 'x'), /Not a zip/);
});
