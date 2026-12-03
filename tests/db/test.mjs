import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';

const db = new PGlite();
const q = (s, p) => db.query(s, p);

await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;  -- as on Supabase
-- On Supabase, migrations run as "postgres", which is NOT a superuser. Mirror that so
-- permission bugs (like #3) show up here.
create role app_owner nosuperuser;
grant create, usage on schema public to app_owner;
grant authenticated, anon, service_role to app_owner;
create schema auth;
grant usage on schema auth to app_owner;
grant usage on schema auth to authenticated, anon, service_role;
grant usage on schema public to authenticated, anon, service_role;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant execute on function auth.uid() to authenticated, anon, service_role, app_owner;
grant select, references, trigger on auth.users to app_owner;
alter table auth.users owner to app_owner;
`);
const dir = new URL('../../supabase/migrations/', import.meta.url);
await db.exec(`set role app_owner`);
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
  await db.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
}
await db.exec(`reset role`);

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
assertEq((await q(`select * from sail_summary`)).rows.length, 1, 'approved user can read sail_summary with seat counts (#3)');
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

// ---------------- v0.2.0 ----------------
const countNotes = async (subjectLike) => (await q(`select count(*)::int c from notifications where subject like $1`, [subjectLike])).rows[0].c;

// #2 posting without an alert; #7 bring chips created with the sail
await as('s1');
const before = await countNotes('New sail:%');
const quiet = (await q(`select create_sail('Quiet sail', now() + interval '4 days', now() + interval '4 days 3 hours',
  null, null, null, 1, null, false, array['Rosé','  ','Swimsuits']) as id`)).rows[0].id;
assertEq(await countNotes('New sail:%'), before, '#2 no alert when p_notify is false');
assertEq((await q(`select label from bring_items where sail_id=$1 order by created_at`, [quiet])).rows.map(r => r.label), ['Rosé', 'Swimsuits'], '#7 bring chips saved, blanks skipped');
await q(`select create_sail('Loud sail', now() + interval '5 days', now() + interval '5 days 3 hours')`);
assertEq(await countNotes('New sail:%') > before, true, '#2 alert by default');

// #1 wording
await as('p6');
await expectErr(`select add_hold($1)`, [quiet], '#1 says captains');

// #4 edit / delete messages
await as('s1');
const ann = (await q(`select post_message(null, 'Dock party at 5') as id`)).rows[0].id;
await as('p6');
await expectErr(`select edit_message($1, 'hacked')`, [ann], '#4 others cannot edit');
await expectErr(`select delete_message($1)`, [ann], '#4 passengers cannot delete others');
await as('s1');
await q(`select edit_message($1, 'Dock party at 6')`, [ann]);
const edited = (await q(`select body, edited_at is not null as e from announcements where id=$1`, [ann])).rows[0];
assertEq([edited.body, edited.e], ['Dock party at 6', true], '#4 author edits, marked edited');
await q(`select delete_message($1)`, [ann]);
assertEq((await q(`select count(*)::int c from announcements where id=$1`, [ann])).rows[0].c, 0, '#4 delete works');

// #5 event list
const evId = (await q(`select add_event_type('Regatta') as id`)).rows[0].id;
await expectErr(`select add_event_type('Regatta')`, [], '#5 no duplicates');
const bm = (await q(`select id from event_types where name='Boatmakase'`)).rows[0].id;
await q(`select rename_event_type($1, 'Boatmakase Night')`, [bm]);
assertEq((await q(`select count(*)::int c from sails where event_tag='Boatmakase'`)).rows[0].c, 0, '#5 rename relabels sails');
await q(`select delete_event_type($1)`, [evId]);
await as('p6');
await expectErr(`select add_event_type('Pirates')`, [], '#5 passengers cannot edit list');

// #6 preferences
const opt = Object.fromEntries((await q(`select id, label from preference_options`)).rows.map(r => [r.label, r.id]));
assertEq(Object.keys(opt).includes('Vegetarian') && Object.keys(opt).includes('Pescatarian'), true, '#6 seeded options');
await q(`select set_my_preferences($1)`, [[opt['Vegetarian'], opt['Motion sensitive']]]);
await q(`select set_my_preferences($1)`, [[opt['Vegetarian']]]);
assertEq((await q(`select count(*)::int c from profile_preferences where user_id=$1`, [ids.p6])).rows[0].c, 1, '#6 preferences replace, not append');
await expectErr(`select add_preference_option('Vegan')`, [], '#6 passengers cannot edit options');
await as('s1');
const vegan = (await q(`select add_preference_option('Vegan') as id`)).rows[0].id;
await q(`select rename_preference_option($1, 'Plant-based')`, [vegan]);
await q(`select delete_preference_option($1)`, [opt['Vegetarian']]);
assertEq((await q(`select count(*)::int c from profile_preferences where user_id=$1`, [ids.p6])).rows[0].c, 0, '#6 deleting an option clears picks');
await as('p7');
await q(`select set_my_preferences($1)`, [[opt['Halal']]]);
await as('p6');
await q(`select set_my_preferences($1)`, [[opt['Gluten-free']]]);
await db.exec(`set role authenticated`);
assertEq((await q(`select count(*)::int c from profile_preferences`)).rows[0].c, 1, '#6 passengers see only their own picks');
assertEq((await q(`select count(*)::int c from preference_options`)).rows[0].c >= 6, true, '#6 options readable');
assertEq((await q(`select count(*)::int c from event_types`)).rows[0].c >= 3, true, '#5 events readable');
await db.exec(`reset role`);
await as('s1');
await db.exec(`set role authenticated`);
assertEq((await q(`select count(*)::int c from profile_preferences`)).rows[0].c, 2, '#6 captains see everyone\'s picks');
await db.exec(`reset role`);

console.log(process.exitCode ? 'SOME TESTS FAILED' : 'ALL PASSED');
