import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';

const db = new PGlite();
const q = (s, p) => db.query(s, p);

await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;  -- as on Supabase
create schema auth;
grant usage on schema auth to authenticated, anon, service_role;
grant usage on schema public to authenticated, anon, service_role;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant execute on function auth.uid() to authenticated, anon, service_role;
`);
const dir = new URL('../../supabase/migrations/', import.meta.url);
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
  await db.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
}

const ids = {};
const mk = async (name) => {
  const r = await q(`insert into auth.users (id, email, raw_user_meta_data) values (gen_random_uuid(), $1, $2) returning id`,
    [`${name}@x.com`, JSON.stringify({ full_name: name })]);
  ids[name] = r.rows[0].id;
};
const as = async (name) => { await q(`select set_config('request.jwt.claim.sub', $1, false)`, [name ? ids[name] : '']); };
const call = async (sql, params = []) => q(sql, params);
const expectErr = async (sql, params, label) => {
  try { await q(sql, params); console.log('FAIL (no error):', label); process.exitCode = 1; }
  catch (e) { console.log('ok error:', label, '->', e.message); }
};
const assertEq = (a, b, label) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) { console.log('FAIL', label, a, '!=', b); process.exitCode = 1; }
  else console.log('ok', label);
};

for (const n of ['s1', 's2', 's3', 's4']) await mk(n);
for (let i = 1; i <= 12; i++) await mk('p' + i);

await q(`update profiles set role='sailor', status='approved' where email='s1@x.com'`);
await as('s1');
for (const n of ['s2', 's3', 's4']) {
  await call(`select set_account_status($1,'approved')`, [ids[n]]);
  await call(`select set_role($1,'sailor')`, [ids[n]]);
}
for (let i = 1; i <= 11; i++) await call(`select set_account_status($1,'approved')`, [ids['p' + i]]);

const sail = (await call(`select create_sail('Evening sail', now() + interval '2 days', now() + interval '2 days 3 hours', 'Boatmakase') as id`)).rows[0].id;
const summary = async () => (await q(`select sailor_count, held_seats, confirmed_count, waitlist_count, passenger_capacity from sail_summary where id=$1`, [sail])).rows[0];
assertEq(await summary(), { sailor_count: 4, held_seats: 1, confirmed_count: 0, waitlist_count: 0, passenger_capacity: 7 }, 'new sail: 4 sailors, 1 hold, 7 seats');

const statuses = [];
for (let i = 1; i <= 9; i++) { await as('p' + i); statuses.push((await call(`select join_sail($1) as s`, [sail])).rows[0].s); }
assertEq(statuses, ['confirmed', 'confirmed', 'confirmed', 'confirmed', 'confirmed', 'confirmed', 'confirmed', 'waitlist', 'waitlist'], 'first 7 confirmed, then waitlist');
await expectErr(`select join_sail($1)`, [sail], 'double signup');

await as('p12');
await expectErr(`select join_sail($1)`, [sail], 'pending user cannot join');

await as('p1');
await expectErr(`select release_hold($1)`, [sail], 'passenger cannot release hold');

await as('s1');
await call(`select release_hold($1)`, [sail]);
assertEq(await summary(), { sailor_count: 4, held_seats: 0, confirmed_count: 8, waitlist_count: 1, passenger_capacity: 8 }, 'release hold -> p8 promoted');

await as('s2');
await call(`select set_sailor_aboard($1,$2,false)`, [sail, ids.s2]);
assertEq(await summary(), { sailor_count: 3, held_seats: 0, confirmed_count: 9, waitlist_count: 0, passenger_capacity: 9 }, 'sailor removes self -> p9 promoted');

await as('p10');
assertEq((await call(`select join_sail($1) as s`, [sail])).rows[0].s, 'waitlist', 'p10 waitlisted (3 sailors + 9 = 12)');
await as('p11');
assertEq((await call(`select join_sail($1) as s`, [sail])).rows[0].s, 'waitlist', 'p11 waitlisted at 12');

await as('s1');
await expectErr(`select set_sailor_aboard($1,$2,true)`, [sail, ids.s2], 'cannot re-add sailor over 12');
await expectErr(`select add_hold($1)`, [sail], 'cannot add hold when full');

await as('p1');
await call(`select leave_sail($1)`, [sail]);
const st = (u) => q(`select status from signups where sail_id=$1 and user_id=$2`, [sail, ids[u]]).then(r => r.rows[0].status);
assertEq([await st('p10'), await st('p11')], ['confirmed', 'waitlist'], 'p1 leaves -> p10 (first in line) promoted');

await as('s1');
const p2signup = (await q(`select id from signups where sail_id=$1 and user_id=$2`, [sail, ids.p2])).rows[0].id;
await call(`select demote($1)`, [p2signup]);
assertEq((await summary()).held_seats, 1, 'demote turns seat into hold');
await call(`select fill_hold($1,$2)`, [sail, ids.p1]);
assertEq((await q(`select status from signups where sail_id=$1 and user_id=$2`, [sail, ids.p1])).rows[0].status, 'confirmed', 'fill hold with specific person');
const total = (await q(`select sailor_count + held_seats + confirmed_count as t from sail_summary where id=$1`, [sail])).rows[0].t;
assertEq(total, 12, 'never more than 12 aboard');

// bring list + messages
await as('p3');
const item = (await call(`select add_bring_item($1,'Rosé',false) as id`, [sail])).rows[0].id;
await call(`select claim_bring_item($1,true)`, [item]);
await as('p4');
await expectErr(`select claim_bring_item($1,true)`, [item], 'cannot claim taken item');
await call(`select post_message($1,'Bringing ice')`, [sail]);
await expectErr(`select post_message(null,'hello all')`, [], 'passenger cannot post to everyone');
await as('s1');
await call(`select post_message(null,'Season opener is May 10!')`);
await call(`select cancel_sail($1)`, [sail]);

const n = (await q(`select subject, count(*)::int c from notifications group by subject order by subject`)).rows;
console.log('notifications:', n.map(r => `${r.c}× ${r.subject}`).join('\n  '));

// RLS check as authenticated role
await as('p12');
await db.exec(`set role authenticated`);
assertEq((await q(`select count(*)::int c from sails`)).rows[0].c, 0, 'pending user sees no sails (RLS)');
assertEq((await q(`select count(*)::int c from sail_summary`)).rows[0].c, 0, 'pending user sees no summary');
await db.exec(`reset role`);
await as('p5');
await db.exec(`set role authenticated`);
assertEq((await q(`select count(*)::int c from sails`)).rows[0].c, 1, 'approved user sees sails');
assertEq((await q(`select count(*)::int c from profiles`)).rows[0].c, 1, 'passenger sees only own profile');
assertEq((await q(`select count(*)::int c from member_directory where email is not null`)).rows[0].c, 0, 'passenger cannot see emails');
await expectErr(`insert into sails (starts_at, ends_at) values (now(), now() + interval '1h')`, [], 'direct insert blocked');
await expectErr(`select _rebalance($1)`, [sail], 'internal function not callable');
await db.exec(`reset role`);
// service-role path (MCP server, edge functions): acts as s1 via x-acting-user header
await as(null);
await db.exec(`set role service_role`);
assertEq((await q(`select count(*)::int c from sails`)).rows[0].c >= 1, true, 'service role can read sails');
await q(`insert into forecasts (sail_id, verdict) values ($1, 'good sailing') on conflict (sail_id) do update set verdict = excluded.verdict`, [sail]);
assertEq((await q(`select count(*)::int c from notifications where sent_at is null`)).rows[0].c > 0, true, 'service role can read the email outbox');
await db.exec(`reset role`);
await q(`select set_config('request.jwt.claims', '{"role":"service_role"}', false)`);
await q(`select set_config('request.headers', $1, false)`, [JSON.stringify({ 'x-acting-user': ids.s1 })]);
const sid = (await q(`select create_sail('MCP sail', now() + interval '3 days', now() + interval '3 days 2 hours') as id`)).rows[0].id;
const by = (await q(`select created_by from sails where id=$1`, [sid])).rows[0].created_by;
assertEq(by, ids.s1, 'service role acts as named sailor');
await q(`select set_config('request.jwt.claims', '', false)`);
await as('p3');
await expectErr(`select create_sail('x', now(), now() + interval '1h')`, [], 'passenger cannot create sail');
console.log(process.exitCode ? 'SOME TESTS FAILED' : 'ALL PASSED');
