// Builds one quality report from the free tools CI runs, for people and for the QA and test agents.
//
//   node tools/quality/report.mjs --lcov web/coverage/lcov.info:web --lcov coverage/node/lcov.info \
//     --rpc rpc.json [--base origin/main] --out quality-report
//
// Writes <out>.json (for agents) and <out>.md (job summary / PR comment). Report only: it never fails.
// --lcov takes path[:prefix]; prefix is prepended to the file paths inside (web's are relative to web/).
// --base turns on patch coverage: lines this branch adds or changes, compared with the merge base.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const all = (flag) => args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []));
const one = (flag) => all(flag)[0];

// --- Coverage: per file, the set of instrumented lines and which were hit -----------------------
const files = new Map(); // path -> Map(line -> hits)
for (const spec of all('--lcov')) {
  const [file, prefix = ''] = spec.split(':');
  if (!fs.existsSync(file)) continue;
  let cur = null;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (line.startsWith('SF:')) {
      const p = (prefix ? `${prefix.replace(/\/$/, '')}/` : '') + line.slice(3).replace(/^\.\//, '');
      cur = files.get(p) ?? new Map();
      files.set(p, cur);
    } else if (line.startsWith('DA:') && cur) {
      const [n, hits] = line.slice(3).split(',').map(Number);
      cur.set(n, Math.max(cur.get(n) ?? 0, hits));
    } else if (line === 'end_of_record') cur = null;
  }
}
const pct = (hit, total) => (total ? Math.round((hit / total) * 1000) / 10 : null);
const sum = (pred) => {
  let hit = 0, total = 0;
  for (const [p, lines] of files) if (pred(p)) for (const h of lines.values()) { total++; if (h > 0) hit++; }
  return { hit, total, pct: pct(hit, total) };
};
const areas = {
  web: sum((p) => p.startsWith('web/')),
  functions: sum((p) => p.startsWith('supabase/functions/')),
  mcp: sum((p) => p.startsWith('mcp/')),
};

// --- Patch coverage ---------------------------------------------------------------------------
const SOURCE = /^(web\/src|supabase\/functions|mcp\/src)\/.*\.(ts|tsx|mjs|js)$/;
let patch = null;
const base = one('--base');
if (base) {
  let diff = '';
  try {
    const mb = execFileSync('git', ['merge-base', base, 'HEAD']).toString().trim();
    diff = execFileSync('git', ['diff', '-U0', mb, 'HEAD', '--', 'web/src', 'supabase/functions', 'mcp/src'], { maxBuffer: 64 << 20 }).toString();
  } catch { /* no base: skip */ }
  const changed = new Map();
  let file = null;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) file = line.startsWith('+++ b/') ? line.slice(6) : null;
    const m = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
    if (m && file && SOURCE.test(file) && !/\.test\.(ts|tsx|mjs)$/.test(file)) {
      const start = Number(m[1]), count = m[2] === undefined ? 1 : Number(m[2]);
      const set = changed.get(file) ?? new Set();
      for (let i = 0; i < count; i++) set.add(start + i);
      changed.set(file, set);
    }
  }
  const perFile = [];
  let hit = 0, total = 0;
  for (const [f, lines] of changed) {
    const cov = files.get(f);
    if (!cov) { perFile.push({ file: f, changed: lines.size, measured: 0, hit: 0, note: 'no tests load this file' }); continue; }
    let h = 0, t = 0;
    for (const n of lines) if (cov.has(n)) { t++; if (cov.get(n) > 0) h++; }
    hit += h; total += t;
    perFile.push({ file: f, changed: lines.size, measured: t, hit: h, pct: pct(h, t) });
  }
  patch = { base, hit, total, pct: pct(hit, total), files: perFile.sort((a, b) => (a.pct ?? -1) - (b.pct ?? -1)) };
}

// --- RPCs, lowest-covered files ------------------------------------------------------------------
const rpcFile = one('--rpc');
const rpc = rpcFile && fs.existsSync(rpcFile) ? JSON.parse(fs.readFileSync(rpcFile, 'utf8')) : null;
const lowest = [...files].map(([p, lines]) => {
  let h = 0; for (const v of lines.values()) if (v > 0) h++;
  return { file: p, lines: lines.size, pct: pct(h, lines.size) };
}).filter((f) => f.lines >= 20).sort((a, b) => a.pct - b.pct || b.lines - a.lines).slice(0, 10);

const report = { generatedAt: new Date().toISOString(), commit: process.env.GITHUB_SHA ?? null, areas, patch, rpc, lowest };
const out = one('--out') ?? 'quality-report';
fs.writeFileSync(`${out}.json`, JSON.stringify(report, null, 2));

// --- Markdown -----------------------------------------------------------------------------------
const fmt = (x) => (x == null ? 'n/a' : `${x}%`);
const md = [];
md.push('<!-- quality-report -->', '## Quality report', '');
md.push('| Area | Line coverage |', '|---|---|');
md.push(`| Web app (\`web/src\`, Vitest) | ${fmt(areas.web.pct)} (${areas.web.hit}/${areas.web.total}) |`);
md.push(`| Edge functions (\`supabase/functions\`, c8) | ${fmt(areas.functions.pct)} (${areas.functions.hit}/${areas.functions.total}) |`);
md.push(`| MCP server (\`mcp/src\`, c8) | ${fmt(areas.mcp.pct)} (${areas.mcp.hit}/${areas.mcp.total}) |`);
if (rpc) md.push(`| Database RPCs called by tests | ${fmt(rpc.pct)} (${rpc.covered}/${rpc.total}) |`);
md.push('');
if (patch) {
  md.push(`**Patch coverage** (changed source lines vs \`${patch.base}\`): ${patch.total ? `${fmt(patch.pct)} (${patch.hit}/${patch.total})` : 'no measurable lines changed'}`);
  if (patch.files.length) {
    md.push('', '<details><summary>Changed files</summary>', '', '| File | Changed lines | Covered |', '|---|---|---|');
    for (const f of patch.files) md.push(`| \`${f.file}\` | ${f.changed} | ${f.note ?? `${f.hit}/${f.measured} (${fmt(f.pct)})`} |`);
    md.push('', '</details>');
  }
  md.push('');
}
if (rpc?.uncovered?.length) md.push(`**RPCs no database test calls:** ${rpc.uncovered.map((r) => `\`${r.name}\``).join(', ')}`, '');
md.push('<sub>Report only; nothing here fails the build. Generated by tools/quality/report.mjs.</sub>');
fs.writeFileSync(`${out}.md`, md.join('\n') + '\n');
console.log(md.join('\n'));
