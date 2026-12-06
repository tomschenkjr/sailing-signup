// Which database RPCs do the database tests call?
//
// Postgres functions aren't covered by JS coverage tools, so this is a simple, honest proxy:
// every public function the migrations define (not dropped later, not a trigger function, not an
// internal `_helper`) should be called by name somewhere in tests/db/*.mjs.
//
//   node tests/db/rpc-coverage.mjs [--json out.json]     prints a summary; exits 0 either way
import fs from 'node:fs';
import path from 'node:path';

const root = new URL('../../', import.meta.url).pathname;
const migDir = path.join(root, 'supabase/migrations');
const testDir = path.join(root, 'tests/db');

const defined = new Map(); // name -> { file, trigger }
for (const f of fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()) {
  const sql = fs.readFileSync(path.join(migDir, f), 'utf8');
  const re = /create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?("?)([a-z_][a-z0-9_]*)\1\s*\(([\s\S]*?)\)\s*returns\s+([a-z_]+)/gi;
  for (const m of sql.matchAll(re)) {
    defined.set(m[2].toLowerCase(), { file: f, trigger: m[4].toLowerCase() === 'trigger' });
  }
  for (const m of sql.matchAll(/drop\s+function\s+(?:if\s+exists\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/gi)) {
    // A later create re-adds it; only drop if no create follows in this same file.
    const name = m[1].toLowerCase();
    const after = sql.slice(m.index + m[0].length);
    if (!new RegExp(`create\\s+(or\\s+replace\\s+)?function\\s+(public\\.)?${name}\\s*\\(`, 'i').test(after)) defined.delete(name);
  }
}

const tests = fs.readdirSync(testDir).filter((f) => f.endsWith('.mjs') && f !== 'rpc-coverage.mjs')
  .map((f) => fs.readFileSync(path.join(testDir, f), 'utf8')).join('\n');

const rpcs = [...defined].filter(([name, d]) => !name.startsWith('_') && !d.trigger).map(([name, d]) => ({ name, file: d.file }))
  .sort((a, b) => a.name.localeCompare(b.name));
const called = (name) => new RegExp(`\\b${name}\\s*\\(`).test(tests) || new RegExp(`['"\`]${name}['"\`]`).test(tests);
const covered = rpcs.filter((r) => called(r.name));
const uncovered = rpcs.filter((r) => !called(r.name));

const report = {
  total: rpcs.length,
  covered: covered.length,
  pct: rpcs.length ? Math.round((covered.length / rpcs.length) * 1000) / 10 : 100,
  uncovered,
};

const out = process.argv.indexOf('--json');
if (out > -1) fs.writeFileSync(process.argv[out + 1], JSON.stringify(report, null, 2));
console.log(`RPCs called by database tests: ${report.covered}/${report.total} (${report.pct}%)`);
if (uncovered.length) console.log(`Not called: ${uncovered.map((r) => r.name).join(', ')}`);
