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
-- The Storage service normally owns these relations. Model only the columns
-- the application migration and policies need for PGlite tests.
create schema storage authorization app_owner;
grant usage on schema storage to authenticated;
create table storage.buckets (
  id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]
);
create table storage.objects (bucket_id text, name text, primary key (bucket_id, name));
alter table storage.buckets owner to app_owner;
alter table storage.objects owner to app_owner;
alter table storage.objects enable row level security;
grant select, insert, delete on storage.objects to authenticated;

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

await q(`update profiles set role='captain', status='approved' where email='s1@x.com'`);
await as('s1');
for (const n of ['s2', 's3', 's4']) {
  await call(`select set_account_status($1,'approved')`, [ids[n]]);
  await call(`select set_role($1,'captain')`, [ids[n]]);
}
for (let i = 1; i <= 11; i++) await call(`select set_account_status($1,'approved')`, [ids['p' + i]]);

const sail = (await call(`select create_sail('Evening sail', now() + interval '2 days', now() + interval '2 days 3 hours', 'Boatmakase') as id`)).rows[0].id;
const summary = async () => (await q(`select captain_count, held_seats, confirmed_count, waitlist_count, passenger_capacity from sail_summary where id=$1`, [sail])).rows[0];
assertEq(await summary(), { captain_count: 4, held_seats: 1, confirmed_count: 0, waitlist_count: 0, passenger_capacity: 7 }, 'new sail: 4 sailors, 1 hold, 7 seats');

const statuses = [];
for (let i = 1; i <= 9; i++) { await as('p' + i); statuses.push((await call(`select join_sail($1)->>'status' as s`, [sail])).rows[0].s); }
assertEq(statuses, ['confirmed', 'confirmed', 'confirmed', 'confirmed', 'confirmed', 'confirmed', 'confirmed', 'waitlist', 'waitlist'], 'first 7 confirmed, then waitlist');
await expectErr(`select join_sail($1)`, [sail], 'double signup');

await as('p12');
await expectErr(`select join_sail($1)`, [sail], 'pending user cannot join');

await as('p1');
await expectErr(`select release_hold($1)`, [sail], 'passenger cannot release hold');

await as('s1');
await call(`select release_hold($1)`, [sail]);
assertEq(await summary(), { captain_count: 4, held_seats: 0, confirmed_count: 8, waitlist_count: 1, passenger_capacity: 8 }, 'release hold -> p8 promoted');

await as('s2');
await call(`select set_captain_aboard($1,$2,false)`, [sail, ids.s2]);
assertEq(await summary(), { captain_count: 3, held_seats: 0, confirmed_count: 9, waitlist_count: 0, passenger_capacity: 9 }, 'sailor removes self -> p9 promoted');

await as('p10');
assertEq((await call(`select join_sail($1)->>'status' as s`, [sail])).rows[0].s, 'waitlist', 'p10 waitlisted (3 captains + 9 = 12)');
await as('p11');
assertEq((await call(`select join_sail($1)->>'status' as s`, [sail])).rows[0].s, 'waitlist', 'p11 waitlisted at 12');

await as('s1');
await expectErr(`select set_captain_aboard($1,$2,true)`, [sail, ids.s2], 'cannot re-add captain over 12');
await expectErr(`select add_hold($1)`, [sail], 'cannot add hold when full');

await as('p1');
await call(`select leave_sail($1)`, [sail]);
const st = (u) => q(`select status from signups where sail_id=$1 and user_id=$2`, [sail, ids[u]]).then(r => r.rows[0].status);
assertEq([await st('p10'), await st('p11')], ['confirmed', 'waitlist'], 'p1 leaves -> p10 (first in line) promoted');

await as('s1');
const p2signup = (await q(`select id from signups where sail_id=$1 and user_id=$2`, [sail, ids.p2])).rows[0].id;
await call(`select move_to_waitlist($1)`, [p2signup]);
assertEq((await summary()).held_seats, 1, 'move to waitlist turns seat into hold');
await call(`select fill_hold($1,$2)`, [sail, ids.p1]);
assertEq((await q(`select status from signups where sail_id=$1 and user_id=$2`, [sail, ids.p1])).rows[0].status, 'confirmed', 'fill hold with specific person');
const total = (await q(`select captain_count + held_seats + confirmed_count as t from sail_summary where id=$1`, [sail])).rows[0].t;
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
assertEq(by, ids.s1, 'service role acts as named captain');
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
await q(`select update_event_type($1, 'Boatmakase Night', null)`, [bm]);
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
await expectErr(`select add_preference_option('Kosher')`, [], '#6 passengers cannot edit options');
await as('s1');
const vegan = (await q(`select add_preference_option('Kosher') as id`)).rows[0].id;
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


// ---------------- v0.3.0 ----------------
// #10 nouns: no 'sailor' role left; the old value is rejected
assertEq((await q(`select count(*)::int c from profiles where role = 'sailor'`)).rows[0].c, 0, '#10 no sailor roles remain');
await as('s1');
await expectErr(`select set_role($1, 'sailor')`, [ids.p9], '#10 old role name rejected');

// A fresh sail: 4 captains + 1 hold -> 7 passenger seats, guest limit defaults to 2
const g = (await q(`select create_sail('Guest sail', now() + interval '6 days', now() + interval '6 days 3 hours', 'Fireworks') as id`)).rows[0].id;
assertEq((await q(`select guest_limit, passenger_capacity from sail_summary where id=$1`, [g])).rows[0], { guest_limit: 2, passenger_capacity: 7 }, '#20 default guest limit 2');
const join = async (who, guests = []) => { await as(who); return (await q(`select join_sail($1, $2::jsonb) as r`, [g, JSON.stringify(guests)])).rows[0].r; };
const confirmedNow = async () => (await q(`select count(*)::int c from signups where sail_id=$1 and status='confirmed'`, [g])).rows[0].c;

// #20 guests: host + 2 guests all seated
assertEq(await join('p1', [{ name: 'Ann', notes: 'Vegan' }, { name: 'Bo' }]), { status: 'confirmed', guests_seated: 2, guests_waiting: 0 }, '#20 host and 2 guests seated');
await as('p2');
await expectErr(`select join_sail($1, $2::jsonb)`, [g, JSON.stringify([{ name: 'a' }, { name: 'b' }, { name: 'c' }])], '#20 over the guest limit');
await expectErr(`select join_sail($1, $2::jsonb)`, [g, JSON.stringify([{ name: '  ' }])], '#20 guest needs a name');
await join('p3'); await join('p4');
assertEq(await confirmedNow(), 5, '#20 five seats taken');
// fill what fits: 2 seats left for p5 + 2 guests
assertEq(await join('p5', [{ name: 'Cy' }, { name: 'Di' }]), { status: 'confirmed', guests_seated: 1, guests_waiting: 1 }, '#20 fill what fits, rest wait');
await as('p6');
await expectErr(`select add_guest($1, 'Eve')`, [g], '#20 must sign up before adding guests');
await as('p1');
await expectErr(`select add_guest($1, 'Fay')`, [g], '#20 add_guest respects the limit');

// #24 confirmed_at
const sg = async (where) => (await q(`select id, status, confirmed_at from signups where sail_id=$1 and ${where}`, [g])).rows[0];
assertEq(Boolean((await sg(`user_id='${ids.p3}'`)).confirmed_at), true, '#24 confirmed on join');
assertEq((await sg(`guest_name='Di'`)).confirmed_at, null, '#24 waitlisted has no confirmed date');

// guest notes are private to the host and captains
await as('p3'); await db.exec(`set role authenticated`);
assertEq((await q(`select count(*)::int c from guest_details`)).rows[0].c, 0, '#20 other passengers cannot see guest notes');
assertEq((await q(`select count(*)::int c from signups where sail_id=$1 and guest_name is not null`, [g])).rows[0].c, 4, '#20 guest names are on the roster');
await db.exec(`reset role`); await as('p1'); await db.exec(`set role authenticated`);
assertEq((await q(`select notes from guest_details`)).rows.map(r => r.notes), ['Vegan'], '#20 host sees their guest notes');
await db.exec(`reset role`); await as('s1'); await db.exec(`set role authenticated`);
assertEq((await q(`select count(*)::int c from guest_details`)).rows[0].c, 1, '#20 captains see guest notes');
await db.exec(`reset role`);

// host leaves -> guests leave too -> waitlisted guest Di moves up and p5 is emailed
await as('p1'); await q(`select leave_sail($1)`, [g]);
assertEq((await q(`select count(*)::int c from signups where sail_id=$1 and (user_id=$2 or host_user_id=$2)`, [g, ids.p1])).rows[0].c, 0, '#20 leaving removes your guests');
const di = await sg(`guest_name='Di'`);
assertEq([di.status, Boolean(di.confirmed_at)], ['confirmed', true], '#20/#24 waitlisted guest moves up with a confirmed date');
assertEq((await q(`select count(*)::int c from notifications where user_id=$1 and subject like 'Your guest Di is on the boat%'`, [ids.p5])).rows[0].c, 1, '#20 host is emailed when their guest gets a seat');

// #11 move_to_waitlist / move_to_boat, #24 clears and resets the date
await join('p6'); await join('p8');   // fill the boat: 7 of 7
assertEq(await confirmedNow(), 7, '#11 boat full before moving people');
await as('s1');
const p3s = await sg(`user_id='${ids.p3}'`);
await q(`select move_to_waitlist($1)`, [p3s.id]);
assertEq((await sg(`user_id='${ids.p3}'`)).confirmed_at, null, '#24 moving to the waitlist clears the date');
assertEq((await sg(`user_id='${ids.p3}'`)).status, 'waitlist', '#11 move_to_waitlist puts them on the waitlist');
await expectErr(`select move_to_boat($1)`, [p3s.id], '#11 move_to_boat refuses when no seat is open');
await q(`select release_hold($1)`, [g]);
assertEq((await sg(`user_id='${ids.p3}'`)).status, 'confirmed', '#11 releasing the hold moves the front of the waitlist up');
await q(`select move_to_waitlist($1)`, [p3s.id]);
await q(`update sails set held_seats = held_seats - 1 where id = $1`, [g]);   // open a seat without auto-filling it
await q(`select move_to_boat($1)`, [p3s.id]);
assertEq((await sg(`user_id='${ids.p3}'`)).status, 'confirmed', '#11 move_to_boat seats a waitlisted person');
await as('p6'); await expectErr(`select move_to_boat($1)`, [p3s.id], '#11 passengers cannot move people');

// captain removing a member removes their guests
await as('s1');
await q(`select remove_signup($1)`, [(await sg(`user_id='${ids.p5}'`)).id]);
assertEq((await q(`select count(*)::int c from signups where sail_id=$1 and host_user_id=$2`, [g, ids.p5])).rows[0].c, 0, '#20 removing a member removes their guests');

// captains set the default; a sail can override it
await as('p6'); await expectErr(`select set_default_guest_limit(0)`, [], '#20 passengers cannot change the default');
await as('s1'); await q(`select set_default_guest_limit(0)`);
const g0 = (await q(`select create_sail('No guests', now() + interval '7 days', now() + interval '7 days 2 hours') as id`)).rows[0].id;
assertEq((await q(`select guest_limit from sails where id=$1`, [g0])).rows[0].guest_limit, 0, '#20 new sails use the captains default');
const g3 = (await q(`select create_sail('Three guests', now() + interval '8 days', now() + interval '8 days 2 hours', null, null, null, 1, null, false, null, 3) as id`)).rows[0].id;
assertEq((await q(`select guest_limit from sails where id=$1`, [g3])).rows[0].guest_limit, 3, '#20 a sail can override the default');
await as('p6'); await expectErr(`select join_sail($1, $2::jsonb)`, [g0, JSON.stringify([{ name: 'x' }])], '#20 no guests when the limit is 0');

// #21 email choices: p7 only wants seat emails
await as('p7');
await q(`select update_my_profile('Pat', null, false, true, false, false)`);
const mail = async (kind) => (await q(`select count(*)::int c from notifications where user_id=$1 and kind=$2`, [ids.p7, kind])).rows[0].c;
const before21 = { n: await mail('new_sail'), c: await mail('chat'), a: await mail('announcement'), m: await mail('my_seat') };
await as('s1');
const s21 = (await q(`select create_sail('Email test', now() + interval '9 days', now() + interval '9 days 2 hours') as id`)).rows[0].id;
await q(`select post_message(null, 'Hello everyone')`);
await as('p7'); await q(`select join_sail($1, '[]'::jsonb)`, [s21]);
await as('s1'); await q(`select post_message($1, 'See you at the dock')`, [s21]);
await q(`select cancel_sail($1)`, [s21]);
assertEq({ n: await mail('new_sail'), c: await mail('chat'), a: await mail('announcement') }, { n: before21.n, c: before21.c, a: before21.a }, '#21 no new-sail, chat or announcement email when turned off');
assertEq(await mail('my_seat') > before21.m, true, '#21 seat email still sent');
assertEq((await q(`select count(*)::int c from notifications where kind not in ('new_sail','my_seat','chat','announcement','account')`)).rows[0].c, 0, '#21 every email has a kind');

// #23 event descriptions
await as('s1');
const fw = (await q(`select id from event_types where name='Fireworks'`)).rows[0].id;
await q(`select update_event_type($1, null, 'Watch the Navy Pier show from the water')`, [fw]);
assertEq((await q(`select name, description from event_types where id=$1`, [fw])).rows[0], { name: 'Fireworks', description: 'Watch the Navy Pier show from the water' }, '#23 description saved, name kept');
await q(`select create_sail('Desc test', now() + interval '10 days', now() + interval '10 days 2 hours', 'Fireworks')`);
assertEq((await q(`select count(*)::int c from notifications where subject like 'New sail: Fireworks%' and body like '%Navy Pier show%'`)).rows[0].c > 0, true, '#23 new-sail email includes the description');
const rg = (await q(`select add_event_type('Regatta', 'Racing day') as id`)).rows[0].id;
await q(`select update_event_type($1, 'Regatta Day', 'Racing day')`, [rg]);
assertEq((await q(`select description from event_types where name='Regatta Day'`)).rows[0].description, 'Racing day', '#23 renaming keeps the description');

// #25 forecasts keep the low end of the wave range
await q(`insert into forecasts (sail_id, wave_min_ft, wave_ft, verdict) values ($1, 1, 3, 'good sailing') on conflict (sail_id) do update set wave_min_ft = 1, wave_ft = 3`, [g]);
assertEq((await q(`select wave_min_ft::int a, wave_ft::int b from forecasts where sail_id=$1`, [g])).rows[0], { a: 1, b: 3 }, '#25 wave range stored');

// #14 favourite music
await as('s1');
const ms = (await q(`select create_sail('Music test', now() + interval '11 days', now() + interval '11 days 3 hours', null, null, null, 1, null, false, null, 2) as id`)).rows[0].id;
await as('p8'); await q(`select join_sail($1, $2::jsonb)`, [ms, JSON.stringify([{ name: 'Gus' }])]);
await as('p9'); await q(`select join_sail($1, '[]'::jsonb)`, [ms]);
await db.exec(`set role authenticated`);
await as('p8');
await q(`select set_my_music($1, $2, $3, 'tidal', 'https://tidal.com/browse/user/123')`,
  [['Yacht rock', '  yacht ROCK ', '', 'City pop'], ['Steely Dan'], ['Peg — Steely Dan']]);
assertEq((await q(`select genres, artists, service from profile_music where user_id=$1`, [ids.p8])).rows[0],
  { genres: ['Yacht rock', 'City pop'], artists: ['Steely Dan'], service: 'tidal' }, '#14 music saved, blanks and duplicates dropped');
await expectErr(`select set_my_music('{}', '{}', '{}', 'napster', null)`, [], '#14 unknown service rejected');
await expectErr(`select set_my_music('{}', '{}', '{}', 'spotify', 'http://x.com')`, [], '#14 profile link must be https');
await q(`select set_my_music($1, $2, $3, 'tidal', 'https://tidal.com/browse/user/123')`,
  [['Yacht rock', 'City pop'], Array.from({ length: 30 }, (_, i) => 'Artist ' + i), ['Peg — Steely Dan']]);
assertEq((await q(`select cardinality(artists) n from profile_music where user_id=$1`, [ids.p8])).rows[0].n, 25, '#14 lists are capped at 25');
await q(`select set_my_music($1, $2, '{}', 'tidal', 'https://tidal.com/browse/user/123')`, [['Yacht rock', 'City pop'], ['Steely Dan']]);
await as('p9'); await q(`select set_my_music($1, $2, '{}', 'spotify', null)`, [['yacht rock'], ['steely dan', 'Sade']]);
assertEq((await q(`select count(*)::int c from profile_music`)).rows[0].c, 1, '#14 passengers only see their own music');
await as('p10'); await q(`select set_my_music($1, '{}', '{}')`, [['Polka']]);
await as('s1'); await q(`select set_my_music('{}', $1, '{}', 'tidal', null)`, [['Steely Dan']]);
assertEq((await q(`select count(*)::int c from profile_music`)).rows[0].c, 4, '#14 captains see everyone’s music');
const sm = (await q(`select sail_music($1) m`, [ms])).rows[0].m;
assertEq({ aboard: sm.aboard, shared: sm.shared, top: sm.artists[0], genres: sm.genres.map((g) => g.name).sort(), services: Object.fromEntries(Object.entries(sm.services).sort()) },
  { aboard: 6, shared: 3, top: { name: 'Steely Dan', count: 3 }, genres: ['City pop', 'Yacht rock'], services: { spotify: 1, tidal: 2 } },
  '#14 sail music counts each person once and ignores people not aboard');
await as('p9'); assertEq((await q(`select (sail_music($1)->>'aboard')::int a`, [ms])).rows[0].a, 6, '#14 people on the sail can see its music');
await as('p10'); await expectErr(`select sail_music($1)`, [ms], '#14 people not on the sail cannot');
await db.exec(`reset role`);

// #14 connected accounts: imports count toward the sail's music; tokens stay private
await db.exec(`set role service_role`);
await q(`insert into music_connections (user_id, service, display_name, token_cipher) values ($1, 'spotify', 'Priya R', 'sealed')`, [ids.p9]);
await q(`insert into music_imports (user_id, service, genres, artists, songs) values ($1, 'spotify', '{Quiet Storm}', '{Sade,Khruangbin}', '{"Peg — Steely Dan"}')`, [ids.p9]);
await db.exec(`set role authenticated`);
await as('p9');
await expectErr(`select token_cipher from music_connections`, [], '#14 people cannot read stored tokens');
assertEq((await q(`select service, display_name from my_music_connections()`)).rows, [{ service: 'spotify', display_name: 'Priya R' }], '#14 people see their own connection');
await as('p8'); assertEq((await q(`select count(*)::int c from my_music_connections()`)).rows[0].c, 0, '#14 …and not other people’s');
assertEq((await q(`select count(*)::int c from music_imports`)).rows[0].c, 0, '#14 imports follow the same privacy as typed music');
await as('s1');
const sm2 = (await q(`select sail_music($1) m`, [ms])).rows[0].m;
assertEq({ sade: sm2.artists.find((a) => a.name.toLowerCase() === 'sade')?.count, khr: sm2.artists.find((a) => a.name === 'Khruangbin')?.count,
  storm: sm2.genres.some((g) => g.name === 'Quiet Storm'), spotify: sm2.services.spotify, shared: sm2.shared },
  { sade: 1, khr: 1, storm: true, spotify: 1, shared: 3 }, '#14 imported favourites count once per person alongside typed ones');
await as('p9'); await q(`select disconnect_music('spotify')`);
await db.exec(`reset role`);
assertEq((await q(`select count(*)::int c from music_imports where user_id=$1`, [ids.p9])).rows[0].c, 0, '#14 disconnecting removes imported favourites');

// #18: only approved members can read FAQ answers, only captains can edit.
await db.exec('set role authenticated');
await as('p12');
assertEq((await q('select count(*)::int as total from faq_questions')).rows[0].total, 0, 'pending user cannot read FAQ');
await as('p1');
const faqParking = (await q("select id, answer from faq_questions where section = 'dock' and anchor = 'parking'")).rows[0];
assertEq(Boolean(faqParking?.answer), true, 'approved member sees seeded FAQ with stable anchors');
await expectErr("select save_faq_question(gen_random_uuid(), 'dock', 'Test', 'Test')", [], 'passenger cannot edit FAQ');
await expectErr('select delete_faq_question($1)', [faqParking.id], 'passenger cannot delete a FAQ question');
await expectErr("update faq_questions set answer = 'Changed'", [], 'FAQ writes require an RPC');
await as('s1');
await q("select save_faq_question($1, 'dock', 'Parking?', 'Meet at the garage.')", [faqParking.id]);
assertEq((await q('select question, answer, anchor from faq_questions where id = $1', [faqParking.id])).rows[0],
  { question: 'Parking?', answer: 'Meet at the garage.', anchor: 'parking' }, 'captain edits without changing the FAQ link');
const faqNew = (await q('select gen_random_uuid() as id')).rows[0].id;
await q("select save_faq_question($1, 'boat', 'New question?', 'New answer.')", [faqNew]);
await q("select save_faq_question($1, 'boat', 'New question?', 'New answer.')", [faqNew]);
assertEq((await q('select count(*)::int as total from faq_questions where id = $1', [faqNew])).rows[0].total, 1,
  'replaying a new FAQ save keeps one question');
await q('select delete_faq_question($1)', [faqNew]);
assertEq((await q('select count(*)::int as total from faq_questions where id = $1', [faqNew])).rows[0].total, 0, 'captain deletes FAQ question');
await db.exec('reset role');

// #31: private Storage policy, image ordering, and queued object deletion.
await db.exec('set role authenticated');
await as('s1');
const photoIds = (await q('select gen_random_uuid() as id from generate_series(1, 3)')).rows.map(({ id }) => id);
const [firstPhoto, secondPhoto, absentPhoto] = photoIds;
const pathFor = (id) => `faq/${faqParking.id}/${id}`;
const addObject = (id) => q("insert into storage.objects values ('faq-images', $1)", [pathFor(id)]);
const saveImage = (id, alt) => q('select save_faq_image($1, $2, $3, null)', [id, faqParking.id, alt]);
await addObject(firstPhoto);
await addObject(secondPhoto);
await expectErr('select save_faq_image($1, $2, $3, null)', [absentPhoto, faqParking.id, 'Missing photo'],
  'FAQ attachment requires an uploaded object');
await expectErr('select save_faq_image($1, $2, $3, null)', [firstPhoto, faqParking.id, ' '],
  'FAQ photos require alt text');
await saveImage(firstPhoto, 'Gate facing the harbor');
await saveImage(secondPhoto, 'Parking garage entrance');
await q('select move_faq_image($1, true)', [secondPhoto]);
const faqImageOrder = () => q('select id from faq_images where question_id = $1 order by sort', [faqParking.id])
  .then(({ rows }) => rows.map(({ id }) => id));
assertEq(await faqImageOrder(), [secondPhoto, firstPhoto], 'captain reorders photos');
await as('p1');
assertEq(await faqImageOrder(), [secondPhoto, firstPhoto], 'approved member can read FAQ image metadata');
assertEq((await q("select count(*)::int as total from storage.objects where bucket_id = 'faq-images'")).rows[0].total, 2,
  'approved member can read private FAQ objects');
await expectErr("insert into storage.objects values ('faq-images', 'passenger-upload')", [], 'passenger cannot upload FAQ photos');
await expectErr('select delete_faq_image($1)', [firstPhoto], 'passenger cannot remove a FAQ photo');
await as('p12');
assertEq(await faqImageOrder(), [], 'pending member cannot read FAQ image metadata');
assertEq((await q("select count(*)::int as total from storage.objects where bucket_id = 'faq-images'")).rows[0].total, 0,
  'pending member cannot read private FAQ objects');
await as('s1');
await q('select delete_faq_image($1)', [firstPhoto]);
await q('select delete_faq_question($1)', [faqParking.id]);
assertEq(await faqImageOrder(), [], 'deleting a question removes its image records');
await db.exec('reset role; set role service_role');
assertEq((await q('select path from faq_image_cleanup order by path')).rows.map(({ path }) => path),
  [pathFor(firstPhoto), pathFor(secondPhoto)].sort(), 'removal and question cascade queue object cleanup');
await db.exec('reset role');

// #28: the web form saves meeting details atomically and preserves the old RPCs.
await db.exec('set role authenticated');
const makeMeetingSail = (title, location, latitude, longitude) => q(
  `select create_sail_with_meeting_spot($1, now() + interval '2 days', now() + interval '2 days 3 hours',
    null, null, null, 1, null, false, null, 2, $2, $3, $4) as id`, [title, location, latitude, longitude]);
await as('p1');
await expectErr(`select create_sail_with_meeting_spot('Passenger', now(), now() + interval '1 hour',
  null, null, null, 1, null, false, null, 2, 'Harbor', null, null)`, [], 'passenger cannot set sail meeting details');
await as('s1');
const meetingSail = (await makeMeetingSail('Meet at the marina', '  Monroe Harbor, Gate 3  ', 41.8759, -87.61)).rows[0].id;
const readMeeting = (id) => q('select location, meeting_latitude, meeting_longitude from sail_summary where id = $1', [id])
  .then(({ rows }) => rows[0]);
assertEq(await readMeeting(meetingSail), { location: 'Monroe Harbor, Gate 3', meeting_latitude: 41.8759, meeting_longitude: -87.61 },
  'new sail exposes its meeting spot and exact pin');
await q("select update_sail($1, 'Legacy update', null, null, null, null, null, 2)", [meetingSail]);
assertEq((await readMeeting(meetingSail)).location, 'Monroe Harbor, Gate 3', 'legacy updates preserve the meeting spot');
await q(`select update_sail_with_meeting_spot($1, 'Updated', null, null, null, null, null, 2,
  'Burnham Harbor', null, null)`, [meetingSail]);
assertEq(await readMeeting(meetingSail), { location: 'Burnham Harbor', meeting_latitude: null, meeting_longitude: null },
  'captain can set a text-only meeting spot');
const noLocation = (await makeMeetingSail('No meeting spot', null, null, null)).rows[0].id;
assertEq((await readMeeting(noLocation)).location, null, 'captain can create a sail without a location');
await expectErr(`select create_sail_with_meeting_spot('Invalid pin', now(), now() + interval '1 hour',
  null, null, null, 1, null, false, null, 2, 'Harbor', 99, -87)`, [], 'invalid coordinates reject the sail transaction');
assertEq((await q("select count(*)::int as total from sails where title = 'Invalid pin'")).rows[0].total, 0,
  'invalid pin did not leave a half-created sail');

// #22: create_sail / update_sail take a location, and the emails include it.
const createWith = (title, location) => q(
  `select create_sail($1, now() + interval '3 days', now() + interval '3 days 3 hours', null, null, null, 1, null, true, null, 2, $2) as id`,
  [title, location]);
const locSail = (await createWith('Located sail', '  Monroe Harbor, Dock C ')).rows[0].id;
const bareSail = (await createWith('Bare sail', null)).rows[0].id;
assertEq((await readMeeting(locSail)).location, 'Monroe Harbor, Dock C', '#22 create_sail stores a trimmed location');
assertEq((await readMeeting(bareSail)).location, null, '#22 create_sail without a location stores none');
await q("select update_sail($1, 'Located sail', null, null, null, null, null, null, 'Burnham Harbor, 500 E Waldron Dr')", [bareSail]);
assertEq((await readMeeting(bareSail)).location, 'Burnham Harbor, 500 E Waldron Dr', '#22 update_sail sets a location');
await q("select update_sail($1, 'Located sail', null, null, null, null, null, null)", [bareSail]);
assertEq((await readMeeting(bareSail)).location, 'Burnham Harbor, 500 E Waldron Dr', '#22 update_sail without p_location keeps it');
await q("select update_sail($1, 'Located sail', null, null, null, null, null, null, '')", [bareSail]);
assertEq((await readMeeting(bareSail)).location, null, '#22 update_sail with an empty location clears it');
await q("select update_sail($1, 'Pinned', null, null, null, null, null, null, 'Pier 1')", [locSail]);
await q('select update_sail_with_meeting_spot($1, $2, null, null, null, null, null, 2, $3, 41.8, -87.6)', [locSail, 'Pinned', 'Pier 1']);
await q("select update_sail($1, 'Pinned', null, null, null, null, null, null, '')", [locSail]);
assertEq(await readMeeting(locSail), { location: null, meeting_latitude: null, meeting_longitude: null }, '#22 clearing the location clears its pin');
await q("select update_sail($1, 'Pinned', null, null, null, null, null, null, 'Monroe Harbor, Dock C')", [locSail]);
await db.exec('reset role; set role service_role');
const locMail = async (subject, like) => (await q(
  'select count(*)::int c from notifications where subject like $1 and body like $2', [subject, like])).rows[0].c;
assertEq((await q("select count(*)::int c from notifications where body like '%Located sail on%' and body like '%Meeting spot: Monroe Harbor, Dock C%'")).rows[0].c > 0, true,
  '#22 new-sail email includes the location');
assertEq((await q("select count(*)::int c from notifications where body like '%Bare sail on%' and body like '%Meeting spot%'")).rows[0].c, 0,
  '#22 new-sail email for a sail without a location has no meeting spot');
await db.exec('reset role; set role authenticated');
await as('s1');
await q("select update_sail($1, 'Pinned', now() + interval '3 days 1 hour', now() + interval '3 days 4 hours', null, null, null, null)", [locSail]);
await db.exec('reset role; set role service_role');
assertEq(await locMail('Time changed: Pinned%', '%Meeting spot: Monroe Harbor, Dock C%') > 0, true, '#22 time-changed email includes the location');
await db.exec('reset role; set role authenticated');
await as('s1');

const photoEvent = (await q("select add_event_type('Photo test', 'Short summary') as id")).rows[0].id;
await q("select update_event_type_details($1, 'Photo test', 'Short summary', 'Longer sailing details.')", [photoEvent]);
const eventObjectPath = (id) => `events/${photoEvent}/${id}`;
for (const id of [firstPhoto, secondPhoto]) {
  await q("insert into storage.objects values ('faq-images', $1)", [eventObjectPath(id)]);
}
await as('p1');
await expectErr("select set_event_type_image($1, $2, 'Harbor')", [photoEvent, firstPhoto], 'passenger cannot set event photos');
await as('s1');
await expectErr("select set_event_type_image($1, $2, '')", [photoEvent, firstPhoto], 'event photos require alt text');
await q("select set_event_type_image($1, $2, 'Harbor at sunset')", [photoEvent, firstPhoto]);
assertEq((await q('select details, image_path, image_alt_text from event_types where id = $1', [photoEvent])).rows[0],
  { details: 'Longer sailing details.', image_path: eventObjectPath(firstPhoto), image_alt_text: 'Harbor at sunset' },
  'event details and header photo are stored together with alt text');
await q("select set_event_type_image($1, $2, 'Harbor from the boat')", [photoEvent, secondPhoto]);
await q('select delete_event_type($1)', [photoEvent]);
await db.exec('reset role; set role service_role');
assertEq((await q("select path from faq_image_cleanup where path like 'events/%' order by path")).rows.map(({ path }) => path),
  [eventObjectPath(firstPhoto), eventObjectPath(secondPhoto)].sort(), 'replacing a photo or deleting its event queues the old object');
await db.exec('reset role');

// ---------------- v0.6.0 ----------------
const seatsOf = async (id) => (await q(`select captain_count, held_seats, confirmed_count, waitlist_count from sail_summary where id=$1`, [id])).rows[0];
const guestRow = async (sailId, name) => (await q(`select status, host_user_id, from_hold from signups where sail_id=$1 and guest_name=$2`, [sailId, name])).rows[0];
const signAs = async (who, sailId, guests = []) => { await as(who); return (await q(`select join_sail($1, $2::jsonb) as r`, [sailId, JSON.stringify(guests)])).rows[0].r; };

// #27 captains bring guests: a held seat first, then an open seat, then the waitlist.
await as('s1');
const cg = (await q(`select create_sail('Captain guests', now() + interval '9 days', now() + interval '9 days 3 hours',
  null, null, null, 1, $1::uuid[], false, null, 2) as id`, [[ids.s1, ids.s2]])).rows[0].id;
assertEq(await seatsOf(cg), { captain_count: 2, held_seats: 1, confirmed_count: 0, waitlist_count: 0 }, '#27 sail: 2 captains, 1 hold, 9 seats');
await q(`select add_guest($1, 'Gus', 'No shellfish')`, [cg]);
assertEq(await guestRow(cg, 'Gus'), { status: 'confirmed', host_user_id: ids.s1, from_hold: true }, '#27 captain guest takes the held seat first');
assertEq((await seatsOf(cg)).held_seats, 0, '#27 the hold is used up');
await q(`select add_guest($1, 'Hal')`, [cg]);
assertEq(await guestRow(cg, 'Hal'), { status: 'confirmed', host_user_id: ids.s1, from_hold: false }, '#27 with no hold left, an open seat');
await expectErr(`select add_guest($1, 'Ivy')`, [cg], '#27 captains use the same guest limit');
await as('s3');
await expectErr(`select add_guest($1, 'Zed')`, [cg], '#27 a captain who is not aboard cannot add guests');
await as('s2'); await q(`select add_guest($1, 'Jo')`, [cg]);
for (const p of ['p1', 'p2', 'p3', 'p6', 'p7', 'p9']) await signAs(p, cg);
await signAs('p10', cg); await signAs('p11', cg);
assertEq(await seatsOf(cg), { captain_count: 2, held_seats: 0, confirmed_count: 10, waitlist_count: 1 }, '#27 guests count toward the 12 aboard');
assertEq((await q(`select count(*)::int c from signups where sail_id=$1`, [cg])).rows[0].c, 11, '#27 captain guests are on the roster');

// Removing a guest from a held seat gives the hold back (nobody moves up); an open seat goes to the waitlist.
await as('s1');
await q(`select remove_guest(id) from signups where sail_id=$1 and guest_name='Gus'`, [cg]);
assertEq(await seatsOf(cg), { captain_count: 2, held_seats: 1, confirmed_count: 9, waitlist_count: 1 }, '#27 removing a held-seat guest restores the hold');
await q(`select add_guest($1, 'Kit')`, [cg]);
assertEq((await guestRow(cg, 'Kit')).from_hold, true, '#27 the restored hold goes to the next captain guest');

// Another captain takes s1 off the sail: s1's guests go, Kit's hold comes back, the waitlist moves up.
await as('s2');
await q(`select set_captain_aboard($1, $2, false)`, [cg, ids.s1]);
assertEq((await q(`select count(*)::int c from signups where sail_id=$1 and host_user_id=$2`, [cg, ids.s1])).rows[0].c, 0, '#27 removing a captain removes their guests');
assertEq(await seatsOf(cg), { captain_count: 1, held_seats: 1, confirmed_count: 9, waitlist_count: 0 }, '#27 held seats return as holds, open seats go to the waitlist');

// The host captain is emailed when their waitlisted guest gets a seat.
await signAs('p8', cg);   // 10 of 10
await as('s2'); await q(`select add_guest($1, 'Lu')`, [cg]);
assertEq((await guestRow(cg, 'Lu')).status, 'confirmed', '#27 last hold goes to the captain guest');
await q(`select remove_guest(id) from signups where sail_id=$1 and guest_name='Jo'`, [cg]);
await signAs('p5', cg);
await as('s2'); await q(`select add_guest($1, 'Mo')`, [cg]);
assertEq((await guestRow(cg, 'Mo')).status, 'waitlist', '#27 no hold and no seat: the waitlist');
await as('s3');
await q(`select remove_signup(id) from signups where sail_id=$1 and user_id=$2`, [cg, ids.p1]);
assertEq((await guestRow(cg, 'Mo')).status, 'confirmed', '#27 waitlisted captain guest moves up');
assertEq((await q(`select count(*)::int c from notifications where user_id=$1 and subject like 'Your guest Mo is on the boat%'`, [ids.s2])).rows[0].c, 1,
  '#27 the host captain gets the seat email');
await as('s2');
await expectErr(`select join_sail($1)`, [cg], '#27 a captain aboard still cannot take a passenger seat');

// A passenger who comes aboard as a captain keeps their guests.
await as('s1');
const cp = (await q(`select create_sail('Promotion', now() + interval '10 days', now() + interval '10 days 2 hours',
  null, null, null, 0, $1::uuid[], false, null, 2) as id`, [[ids.s1]])).rows[0].id;
await signAs('s3', cp, [{ name: 'Ned' }]);
await as('s1'); await q(`select set_captain_aboard($1, $2, true)`, [cp, ids.s3]);
assertEq(await guestRow(cp, 'Ned'), { status: 'confirmed', host_user_id: ids.s3, from_hold: false }, '#27 coming aboard as a captain keeps your guests');
assertEq(await seatsOf(cp), { captain_count: 2, held_seats: 0, confirmed_count: 1, waitlist_count: 0 }, '#27 the passenger seat became a captain seat');

// #30 email changes: Supabase updates auth.users after confirmation; the profile follows.
const p2Seats = (await q(`select count(*)::int c from signups where user_id=$1`, [ids.p2])).rows[0].c;
await q(`update auth.users set email='p2.new@x.com' where id=$1`, [ids.p2]);
assertEq((await q(`select email, previous_emails from profiles where id=$1`, [ids.p2])).rows[0],
  { email: 'p2.new@x.com', previous_emails: ['p2@x.com'] }, '#30 profile email follows the confirmed change');
await q(`update auth.users set email='P2.NEW@x.com' where id=$1`, [ids.p2]);
await q(`update auth.users set email='p2.later@x.com' where id=$1`, [ids.p2]);
assertEq((await q(`select email, previous_emails from profiles where id=$1`, [ids.p2])).rows[0],
  { email: 'p2.later@x.com', previous_emails: ['p2@x.com', 'P2.NEW@x.com'] }, '#30 earlier addresses kept once, case-only changes not listed');
await q(`update auth.users set raw_user_meta_data='{"full_name":"p2"}' where id=$1`, [ids.p2]);
assertEq((await q(`select email from profiles where id=$1`, [ids.p2])).rows[0].email, 'p2.later@x.com', '#30 other account updates leave the email alone');
assertEq((await q(`select count(*)::int c from signups where user_id=$1`, [ids.p2])).rows[0].c, p2Seats, '#30 seats stay with the account');
assertEq((await q(`select role, status from profiles where id=$1`, [ids.p2])).rows[0], { role: 'passenger', status: 'approved' }, '#30 role and approval stay');
await as('p3');
assertEq((await q(`select count(*)::int c from member_directory where email is not null`)).rows[0].c, 0, '#30 passengers still cannot see emails');

// #53 Remove from App
await as('p3'); await expectErr(`select remove_from_app($1)`, [ids.p4], '#53 passengers cannot remove people');
await as('s1');
await expectErr(`select remove_from_app($1)`, [ids.s1], '#53 a captain cannot remove themselves');
await expectErr(`select remove_from_app($1)`, [ids.s2], '#53 captains are made passengers first');
// p4 sailed in the past (with a guest, and wrote in the chat) and is booked on a future sail with a guest.
const past = (await q(`select create_sail('Last month', now() - interval '30 days', now() - interval '30 days' + interval '3 hours',
  null, null, null, 0, $1::uuid[], false) as id`, [[ids.s1]])).rows[0].id;
await q(`insert into signups (sail_id, user_id, status, position) values ($1, $2, 'confirmed', 1)`, [past, ids.p4]);
await q(`insert into signups (sail_id, host_user_id, guest_name, status, position) values ($1, $2, 'Pat', 'confirmed', 2)`, [past, ids.p4]);
await q(`insert into announcements (sail_id, author_id, body) values ($1, $2, 'Great sail!')`, [past, ids.p4]);
const soon = (await q(`select create_sail('Small boat', now() + interval '11 days', now() + interval '11 days 2 hours',
  null, null, null, 9, $1::uuid[], false, null, 1) as id`, [[ids.s1]])).rows[0].id;
await signAs('p4', soon, [{ name: 'Quin' }]);
await signAs('p5', soon);
assertEq(await seatsOf(soon), { captain_count: 1, held_seats: 9, confirmed_count: 2, waitlist_count: 1 }, '#53 setup: p4 and guest aboard, p5 waiting');
await as('s1'); await q(`select remove_from_app($1)`, [ids.p4]);
assertEq((await q(`select (select count(*)::int from auth.users where id=$1) a, (select count(*)::int from profiles where id=$1) p`, [ids.p4])).rows[0],
  { a: 0, p: 0 }, '#53 the account and profile are deleted');
assertEq((await q(`select status, user_id from signups where sail_id=$1`, [soon])).rows, [{ status: 'confirmed', user_id: ids.p5 }],
  '#53 future seats and guests are freed and the waitlist moves up');
assertEq((await q(`select user_id, host_user_id, guest_name from signups where sail_id=$1 order by position`, [past])).rows,
  [{ user_id: null, host_user_id: null, guest_name: null }, { user_id: null, host_user_id: null, guest_name: 'Pat' }],
  '#53 past sails keep a former-member row and their guest');
assertEq((await q(`select author_id, body from announcements where sail_id=$1`, [past])).rows, [{ author_id: null, body: 'Great sail!' }],
  '#53 past chat messages stay');
await q(`select remove_from_app($1)`, [ids.p12]);
assertEq((await q(`select count(*)::int c from profiles where id=$1`, [ids.p12])).rows[0].c, 0, '#53 an account never approved can be removed');
await expectErr(`select remove_from_app($1)`, [ids.p12], '#53 removing twice says not found');
// Deleting someone in the Supabase dashboard frees their seats the same way.
await signAs('p6', soon);
await q(`delete from auth.users where id=$1`, [ids.p5]);
assertEq((await q(`select user_id from signups where sail_id=$1`, [soon])).rows, [{ user_id: ids.p6 }], '#53 dashboard deletes free seats too');

// ---------------- v0.7.0 ----------------
// #64 tiers: picked on approval, captains only.
const tierOf = async (name) => (await q(`select tier from member_tiers where user_id=$1`, [ids[name]])).rows[0]?.tier ?? null;
for (const n of ['t1', 't2', 't3']) await mk(n);
await as('s1');
await q(`select approve_member($1, 1)`, [ids.t1]);
assertEq([(await q(`select status from profiles where id=$1`, [ids.t1])).rows[0].status, await tierOf('t1')], ['approved', 1], '#64 approving sets the tier');
await expectErr(`select approve_member($1, 4)`, [ids.t2], '#64 only tiers 1 to 3');
assertEq((await q(`select status from profiles where id=$1`, [ids.t2])).rows[0].status, 'pending', '#64 a bad tier approves nobody');
await q(`select set_account_status($1, 'approved')`, [ids.t2]);
assertEq(await tierOf('t2'), 3, '#64 approving without a tier (older screens, MCP) gives tier 3');
await q(`select set_tier($1, 2)`, [ids.t2]);
assertEq(await tierOf('t2'), 2, '#64 captains change a tier');
await q(`select set_role($1, 'captain')`, [ids.t3]);
await q(`select set_account_status($1, 'approved')`, [ids.t3]);
assertEq(await tierOf('t3'), null, '#64 captains are not given a tier');
await q(`select set_role($1, 'passenger')`, [ids.t3]);
assertEq(await tierOf('t3'), 3, '#64 a captain made a passenger gets tier 3');
await as('t1');
await expectErr(`select set_tier($1, 1)`, [ids.t2], '#64 passengers cannot set tiers');
await db.exec(`set role authenticated`);
assertEq((await q(`select count(*)::int c from member_tiers`)).rows[0].c, 0, '#64 passengers cannot see any tier, even their own');
await db.exec(`reset role`);
await as('s1');
await db.exec(`set role authenticated`);
assertEq((await q(`select count(*)::int c from member_tiers where user_id = any($1)`, [[ids.t1, ids.t2, ids.t3]])).rows[0].c, 3, '#64 captains see tiers');
await expectErr(`insert into member_tiers (user_id, tier) values ($1, 1)`, [ids.p3], '#64 tiers change only through the RPCs');
await db.exec(`reset role`);

// #16 reminders: confirmed passengers and captains get one, 24 hours before; waitlist gets none.
await as('s1');
const rem = (await q(`select create_sail('Reminder sail', now() + interval '20 hours', now() + interval '22 hours',
  null, null, null, 1, $1::uuid[], false, null, 2) as id`, [[ids.s1, ids.s2]])).rows[0].id;
const far = (await q(`select create_sail('Far sail', now() + interval '3 days', now() + interval '3 days 2 hours',
  null, null, null, 1, $1::uuid[], false, null, 2) as id`, [[ids.s1]])).rows[0].id;
await signAs('p1', rem); await signAs('p2', rem); await signAs('p1', far);
await q(`insert into signups (sail_id, user_id, status, position) values ($1, $2, 'waitlist', 999999)`, [rem, ids.p3]);
await q(`delete from notifications`);
await as('p1');
await db.exec(`set role authenticated`);
await expectErr(`select queue_sail_reminders()`, [], '#16 members cannot queue reminders');
await db.exec(`reset role`);
await db.exec(`set role service_role`);
assertEq((await q(`select queue_sail_reminders() n`)).rows[0].n >= 4, true, '#16 service role queues reminders');
await db.exec(`reset role`);
const remRows = (await q(`select u.email, n.reply_to from notifications n join profiles u on u.id = n.user_id where n.sail_id = $1 order by 1`, [rem])).rows;
assertEq(remRows.map((x) => x.email), ['p1@x.com', 'p2.later@x.com', 's1@x.com', 's2@x.com'], '#16 passengers and captains on the boat, not the waitlist');
assertEq(remRows[0].reply_to, ['s1@x.com', 's2@x.com'], '#16 replies go to that sail\'s captains');
assertEq((await q(`select count(*)::int c from notifications where sail_id = $1`, [far])).rows[0].c, 0, '#16 sails more than 24 hours away wait');
await q(`select queue_sail_reminders()`);
assertEq((await q(`select count(*)::int c from notifications where sail_id = $1`, [rem])).rows[0].c, 4, '#16 a second run sends nothing more');
assertEq((await seatsOf(rem)).confirmed_count, 2, '#16 reminders leave the roster alone');

// #60 locking sign-ups: closed 3 hours before the start by default; drops and captains still work.
await as('s1');
const lk = (await q(`select create_sail('Lock sail', now() + interval '2 hours', now() + interval '4 hours',
  null, null, null, 1, $1::uuid[], false, null, 2) as id`, [[ids.s1]])).rows[0].id;
const lkEarly = (await q(`select create_sail('Early sail', now() + interval '5 hours', now() + interval '7 hours',
  null, null, null, 1, $1::uuid[], false, null, 2) as id`, [[ids.s1]])).rows[0].id;
assertEq((await q(`select lock_hours_before, locks_at < now() as locked from sail_summary where id=$1`, [lk])).rows[0], { lock_hours_before: null, locked: true }, '#60 default lock is 3 hours before');
await as('p1'); await expectErr(`select join_sail($1)`, [lk], '#60 passengers cannot join after the lock');
await as('p1'); await signAs('p1', lkEarly);
await as('p1'); await expectErr(`select set_sail_lock_hours($1, 1)`, [lk], '#60 passengers cannot set a sail lock');
await expectErr(`select set_default_lock_hours(1)`, [], '#60 passengers cannot set the default lock');
// A host who signed up before the lock cannot add a guest once it passes; they can still drop a guest and leave.
await as('s1'); await q(`select set_sail_lock_hours($1, 1)`, [lkEarly]);
await signAs('p2', lkEarly);
await as('p2'); await q(`select add_guest($1, 'Early guest')`, [lkEarly]);
await as('s1'); await q(`select set_sail_lock_hours($1, 6)`, [lkEarly]);
await as('p2'); await expectErr(`select add_guest($1, 'Late guest')`, [lkEarly], '#60 guests follow the host after the lock');
await q(`select remove_guest((select id from signups where sail_id=$1 and guest_name='Early guest'))`, [lkEarly]);
assertEq((await q(`select count(*)::int c from signups where sail_id=$1 and host_user_id=$2`, [lkEarly, ids.p2])).rows[0].c, 0, '#60 a guest can be dropped after the lock');
await q(`select leave_sail($1)`, [lkEarly]);
assertEq((await q(`select count(*)::int c from signups where sail_id=$1 and user_id=$2`, [lkEarly, ids.p2])).rows[0].c, 0, '#60 members can leave after the lock');
await as('p3'); await expectErr(`select join_sail($1)`, [lkEarly], '#60 a per-sail window of 6 hours closes a sail 5 hours out');
// A per-sail window can reopen a locked sail; null returns it to the default.
await as('s1'); await q(`select set_sail_lock_hours($1, 1)`, [lk]);
await signAs('p3', lk);
assertEq((await q(`select count(*)::int c from signups where sail_id=$1 and user_id=$2`, [lk, ids.p3])).rows[0].c, 1, '#60 a per-sail window can reopen sign-ups');
await as('s1');
await expectErr(`select set_sail_lock_hours($1, 200)`, [lk], '#60 lock window is capped');
await q(`select set_sail_lock_hours($1, null)`, [lk]);
assertEq((await q(`select lock_hours_before from sail_summary where id=$1`, [lk])).rows[0].lock_hours_before, null, '#60 a sail can go back to the default');
// Captains bypass the lock, and can change the default.
await q(`select add_guest($1, 'Captain guest')`, [lk]);
assertEq((await q(`select count(*)::int c from signups where sail_id=$1 and guest_name='Captain guest'`, [lk])).rows[0].c, 1, '#60 captains still add people after the lock');
await q(`select set_default_lock_hours(1)`);
await signAs('p1', lk);
assertEq((await q(`select count(*)::int c from signups where sail_id=$1 and user_id=$2`, [lk, ids.p1])).rows[0].c, 1, '#60 captains can change the default lock');
await as('s1'); await q(`select set_default_lock_hours(3)`);

// #73 tier signup windows: tier 1 at once, tier 2 after 14 days, tier 3 after 21; captains bypass.
for (const n of ['w1', 'w2', 'w3', 'w4']) await mk(n);
await as('s1');
for (const n of ['w1', 'w2', 'w3', 'w4']) await q(`select approve_member($1, $2)`, [ids[n], { w1: 1, w2: 2, w3: 3, w4: 3 }[n]]);
const tw = (await q(`select create_sail('Tier sail', now() + interval '60 days', now() + interval '60 days 3 hours',
  null, null, null, 1, $1::uuid[], false, null, 2) as id`, [[ids.s1]])).rows[0].id;
const opensIn = async (who, sail) => { await as(who); return Math.round((await q(`select extract(epoch from my_signup_opens_at($1) - now())/86400 d`, [sail])).rows[0].d); };
assertEq([await opensIn('w1', tw), await opensIn('w2', tw), await opensIn('w3', tw), await opensIn('s1', tw)], [0, 14, 21, 0], '#73 each tier gets its own opening time');
await as('w3'); await expectErr(`select join_sail($1)`, [tw], '#73 tier 3 cannot join before day 21');
await as('w2'); await expectErr(`select join_sail($1)`, [tw], '#73 tier 2 cannot join before day 14');
await signAs('w1', tw);
await as('w1'); await q(`select add_guest($1, 'Tier guest')`, [tw]);
assertEq((await q(`select count(*)::int c from signups where sail_id=$1 and host_user_id=$2`, [tw, ids.w1])).rows[0].c, 1, '#73 tier 1 joins and adds a guest at once');
await as('w3'); await expectErr(`select add_guest($1, 'Early guest')`, [tw], '#73 guests follow the host window');
await as('s1'); await q(`select add_guest($1, 'Captain tier guest')`, [tw]);
assertEq((await q(`select count(*)::int c from signups where sail_id=$1 and guest_name='Captain tier guest'`, [tw])).rows[0].c, 1, '#73 captains bypass the windows');
// No waitlist before the window: fill the boat, then a tier 3 passenger still cannot queue.
await q(`update sails set held_seats = 0 where id = $1`, [tw]);
await q(`insert into signups (sail_id, host_user_id, guest_name, status, position, added_by)
  select $1, $2, 'Filler ' || n, 'confirmed', 100 + n, $2 from generate_series(1, 12 - (select count(*)::int from signups where sail_id = $1 and status = 'confirmed') - 1) n`, [tw, ids.s1]);
assertEq((await q(`select (select count(*) from sail_captains where sail_id=$1) + count(*) c from signups where sail_id=$1 and status='confirmed'`, [tw])).rows[0].c, 12, '#73 boat is full');
await as('w3'); await expectErr(`select join_sail($1)`, [tw], '#73 no waitlist before the window opens');
await as('w3'); await db.exec(`set role authenticated`);
await expectErr(`select _signup_opens_at(s, $2) from sails s where id = $1`, [tw, ids.w1], '#73 passengers cannot call _signup_opens_at directly');
await db.exec(`reset role`);
await as('w3'); await expectErr(`select open_sail_to_all($1)`, [tw], '#73 passengers cannot open a sail to all');
await db.exec(`set role authenticated`);
const seenWin = (await q(`select count(*)::int c from sail_windows`)).rows[0].c;
await db.exec(`reset role`);
assertEq(seenWin, 0, '#73 passengers cannot read windows');
await as('s1'); await q(`select open_sail_to_all($1)`, [tw]);
assertEq(await opensIn('w3', tw), 0, '#73 open_sail_to_all opens it for tier 3');
await signAs('w3', tw);
assertEq((await q(`select count(*)::int c from signups where sail_id=$1 and user_id=$2`, [tw, ids.w3])).rows[0].c, 1, '#73 tier 3 joins once opened');
// Sails starting within 21 days open to all; a per-sail override and the defaults apply to new sails.
await as('s1');
const tn = (await q(`select create_sail('Near sail', now() + interval '20 days', now() + interval '20 days 3 hours',
  null, null, null, 1, $1::uuid[], false, null, 2) as id`, [[ids.s1]])).rows[0].id;
assertEq(await opensIn('w4', tn), 0, '#73 a sail within 21 days opens to all');
await as('s1');
const to = (await q(`select create_sail('Override sail', now() + interval '60 days', now() + interval '60 days 3 hours',
  null, null, null, 1, $1::uuid[], false, null, 2, null, 2, 5) as id`, [[ids.s1]])).rows[0].id;
assertEq([await opensIn('w2', to), await opensIn('w4', to)], [2, 5], '#73 create_sail overrides the windows');
await as('s1'); await expectErr(`select create_sail('Bad', now() + interval '60 days', now() + interval '61 days', null, null, null, 1, null, false, null, 2, null, 9, 3)`, [], '#73 tier 3 cannot open before tier 2');
await q(`select set_default_tier_windows(7, 10)`);
await as('s1');
const td = (await q(`select create_sail('Default sail', now() + interval '60 days', now() + interval '60 days 3 hours',
  null, null, null, 1, $1::uuid[], false, null, 2) as id`, [[ids.s1]])).rows[0].id;
assertEq([await opensIn('w2', td), await opensIn('w4', td)], [7, 10], '#73 captains change the default windows');
await as('s1'); await q(`select set_default_tier_windows(14, 21)`);
await as('w3'); await expectErr(`select set_default_tier_windows(1, 2)`, [], '#73 passengers cannot change the defaults');

// #74 staged new-sail emails: each tier gets the email once, when its window opens.
{
  await as('s1');
  const em = (await q(`select create_sail('Staged sail', now() + interval '60 days', now() + interval '60 days 3 hours',
    null, null, null, 1, $1::uuid[], true, null, 2) as id`, [[ids.s1]])).rows[0].id;
  const got = async (sail) => Object.fromEntries((await q(`select p.full_name n, count(*)::int c from notifications n join profiles p on p.id = n.user_id
    where n.sail_id = $1 and n.kind = 'new_sail' and p.full_name in ('w1','w2','w3','w4') group by 1`, [sail])).rows.map((r) => [r.n, r.c]));
  assertEq(await got(em), { w1: 1 }, '#74 tier 1 gets the email at once; tiers 2 and 3 wait');
  assertEq((await q(`select count(*)::int c from notifications where sail_id=$1 and user_id=$2`, [em, ids.s1])).rows[0].c, 0, '#74 the poster is not emailed');
  await q(`select queue_new_sail_emails()`);
  assertEq(await got(em), { w1: 1 }, '#74 the job sends nothing before a window opens');
  await q(`update sail_windows set tier2_at = now() where sail_id=$1`, [em]);
  await q(`update profiles set notify_new_sails = false where id = $1`, [ids.w4]);
  await q(`select queue_new_sail_emails()`);
  await q(`select queue_new_sail_emails()`);
  assertEq(await got(em), { w1: 1, w2: 1 }, '#74 tier 2 gets the email once when its window opens');
  const body2 = (await q(`select body from notifications where sail_id=$1 and user_id=$2`, [em, ids.w2])).rows[0].body;
  assertEq([/Signup opened for you on/.test(body2), /tier/i.test(body2)], [true, false], '#74 the email says when signup opened, never the tier');
  await q(`update sail_windows set tier3_at = now() where sail_id=$1`, [em]);
  await q(`select queue_new_sail_emails()`);
  await q(`select queue_new_sail_emails()`);
  assertEq(await got(em), { w1: 1, w2: 1, w3: 1 }, '#74 tier 3 gets it once; a "New sails" opt-out gets none');
  assertEq((await q(`select email_done from sail_windows where sail_id=$1`, [em])).rows[0].email_done, true, '#74 the job stops once all windows are open');
  await q(`update profiles set notify_new_sails = true where id = $1`, [ids.w4]);

  // Opening to all early sends to the remaining tiers then, once.
  await as('s1');
  const eo = (await q(`select create_sail('Early open sail', now() + interval '60 days', now() + interval '60 days 3 hours',
    null, null, null, 1, $1::uuid[], true, null, 2) as id`, [[ids.s1]])).rows[0].id;
  assertEq(await got(eo), { w1: 1 }, '#74 a new sail starts with tier 1 only');
  await q(`select open_sail_to_all($1)`, [eo]);
  await q(`select open_sail_to_all($1)`, [eo]);
  await q(`select queue_new_sail_emails()`);
  assertEq(await got(eo), { w1: 1, w2: 1, w3: 1, w4: 1 }, '#74 opening to all emails the remaining tiers once');

  // A sail posted without the email never sends one, even as windows open.
  await as('s1');
  const eq = (await q(`select create_sail('Quiet staged sail', now() + interval '60 days', now() + interval '60 days 3 hours',
    null, null, null, 1, $1::uuid[], false, null, 2) as id`, [[ids.s1]])).rows[0].id;
  await q(`select open_sail_to_all($1)`, [eq]);
  await q(`select queue_new_sail_emails()`);
  assertEq(await got(eq), {}, '#74 no email when the captain posted without notifying');
  await as('w3'); await db.exec(`set role authenticated`);
  await expectErr(`select queue_new_sail_emails()`, [], '#74 passengers cannot run the email job');
  await db.exec(`reset role`);
}

// #63 profile setup
{
  await mk('q1');
  const mig = fs.readFileSync(new URL('20261208000000_profile_setup.sql', dir), 'utf8');
  const backfill = mig.match(/^update public\.profiles set setup_completed_at = now\(\) where status = 'approved';$/m)?.[0];
  assertEq(Boolean(backfill), true, '#63 migration backfills approved profiles');
  const done = async (n) => (await q(`select setup_completed_at is not null as d from profiles where id=$1`, [ids[n]])).rows[0].d;

  // Approving someone after the migration leaves setup open; the backfill closes it for existing members.
  assertEq(await done('p8'), false, '#63 new approvals still have setup to do');
  await db.exec(backfill);
  assertEq([await done('p8'), await done('s1'), await done('q1')], [true, true, false], '#63 backfill marks approved members complete, not pending ones');
  await q(`update profiles set setup_completed_at = null where id = any($1)`, [[ids.p8, ids.p9, ids.s1]]);

  await as('p8');
  await q(`select update_my_profile('Pat Eight', '312-555-0100', null, null, null, null, 'a_few', 'Sailed on a dinghy', 'often', false, 'Shellfish allergy')`);
  assertEq((await q(`select sailing_experience, sailing_note, seasickness, warn_bumpy, dietary_note, phone from profiles where id=$1`, [ids.p8])).rows[0],
    { sailing_experience: 'a_few', sailing_note: 'Sailed on a dinghy', seasickness: 'often', warn_bumpy: false, dietary_note: 'Shellfish allergy', phone: '312-555-0100' }, '#63 new fields save');
  await q(`select update_my_profile('Pat Eight', '312-555-0100', false)`);
  assertEq((await q(`select sailing_experience, seasickness, warn_bumpy, dietary_note, notify_new_sails from profiles where id=$1`, [ids.p8])).rows[0],
    { sailing_experience: 'a_few', seasickness: 'often', warn_bumpy: false, dietary_note: 'Shellfish allergy', notify_new_sails: false }, '#63 null leaves new fields as they are');
  await q(`select update_my_profile('Pat Eight', '312-555-0100', true, null, null, null, null, null, null, null, '')`);
  assertEq((await q(`select dietary_note from profiles where id=$1`, [ids.p8])).rows[0].dietary_note, null, '#63 a blank note clears it');
  await expectErr(`select update_my_profile('Pat', null, null, null, null, null, 'expert')`, [], '#63 bad experience rejected');
  await expectErr(`select update_my_profile('Pat', null, null, null, null, null, null, null, 'always')`, [], '#63 bad seasickness rejected');
  await expectErr(`select update_my_profile('Pat', null, null, null, null, null, null, $1)`, ['x'.repeat(281)], '#63 long note rejected');

  const motion = async (n) => (await q(`select count(*)::int c from profile_preferences pp join preference_options o on o.id = pp.option_id
    where pp.user_id=$1 and o.label='Motion sensitive'`, [ids[n]])).rows[0].c;
  assertEq(await motion('p8'), 1, '#63 seasickness often adds Motion sensitive');
  await q(`select set_my_preferences($1)`, [[opt['Halal']]]);
  assertEq(await motion('p8'), 1, '#63 saving food picks keeps Motion sensitive');
  await q(`select update_my_profile('Pat Eight', '312-555-0100', null, null, null, null, null, null, 'unsure')`);
  assertEq(await motion('p8'), 0, '#63 seasickness unsure removes Motion sensitive');
  await q(`select update_my_profile('Pat Eight', '312-555-0100', null, null, null, null, null, null, 'sometimes')`);
  assertEq(await motion('p8'), 1, '#63 seasickness sometimes adds it again');

  assertEq(await done('p8'), false, '#63 saving answers does not finish setup');
  await q(`select complete_profile_setup()`);
  await q(`select complete_profile_setup()`);
  assertEq([await done('p8'), await done('p9')], [true, false], '#63 complete_profile_setup only affects the caller');

  // Other passengers cannot read the new fields; captains can.
  await db.exec(`set role authenticated`);
  assertEq((await q(`select id from profiles where seasickness is not null`)).rows.map((r) => r.id), [ids.p8], '#63 passengers only see their own answers');
  assertEq(Object.keys((await q(`select * from member_directory limit 1`)).rows[0]).sort(), ['email', 'full_name', 'id', 'role'], '#63 member directory stays minimal');
  await db.exec(`reset role`);
  await as('s1');
  await db.exec(`set role authenticated`);
  assertEq((await q(`select id from profiles where seasickness is not null`)).rows.map((r) => r.id), [ids.p8], '#63 captains read the answers');
  await db.exec(`reset role`);
  await as('p8');
  await expectErr(`select add_preference_option('Kosher-style', 'food')`, [], '#63 passengers cannot add options');
  await as('s1');
  const kid = (await q(`select add_preference_option('Dairy-free', 'food') as id`)).rows[0].id;
  assertEq((await q(`select category from preference_options where id=$1`, [kid])).rows[0].category, 'food', '#63 options take a category');
  await expectErr(`select add_preference_option('Odd', 'weird')`, [], '#63 bad category rejected');
  assertEq((await q(`select label, category from preference_options where label in ('Vegan','Motion sensitive','Halal') order by label`)).rows.map((r) => r.category),
    ['food', 'comfort', 'food'], '#63 existing options categorised, Vegan seeded');
}

// Identity helpers, update_guest and delete_bring_item
{
  const bool = async (fn) => (await q(`select ${fn}() as v`)).rows[0].v;
  await as('s1');
  assertEq([await bool('is_captain'), await bool('is_approved')], [true, true], 'is_captain/is_approved: approved captain');
  await as('p1');
  assertEq([await bool('is_captain'), await bool('is_approved')], [false, true], 'is_captain/is_approved: approved passenger is not a captain');
  await as('p12');
  assertEq([await bool('is_captain'), await bool('is_approved')], [false, false], 'is_captain/is_approved: pending member is neither');
  await as(null);
  assertEq([await bool('is_captain'), await bool('is_approved')], [false, false], 'is_captain/is_approved: signed-out caller is neither');

  await as('s1');
  const hs = (await q(`select create_sail('Helper sail', now() + interval '9 days', now() + interval '9 days 2 hours', null, null, null, 1, null, false, null, 3) as id`)).rows[0].id;
  await as('p1'); await q(`select join_sail($1)`, [hs]);
  await as('p2'); await q(`select join_sail($1)`, [hs]);

  // update_guest
  await as('p1');
  const gid = (await q(`select add_guest($1, 'Gus', 'Vegan') as id`, [hs])).rows[0].id;
  const guest = async () => (await q(`select s.guest_name, d.notes from signups s left join guest_details d on d.signup_id = s.id where s.id=$1`, [gid])).rows[0];
  await q(`select update_guest($1, '  Gus G  ', ' Nuts ')`, [gid]);
  assertEq(await guest(), { guest_name: 'Gus G', notes: 'Nuts' }, 'update_guest: host edits name and notes (trimmed)');
  await expectErr(`select update_guest($1, '  ', 'x')`, [gid], 'update_guest: name required');
  await expectErr(`select update_guest(gen_random_uuid(), 'x', null)`, [], 'update_guest: unknown guest');
  await q(`select update_guest($1, 'Gus G', '')`, [gid]);
  assertEq((await guest()).notes, null, 'update_guest: blank notes clear them');
  await as('p2');
  await expectErr(`select update_guest($1, 'Hacked', null)`, [gid], 'update_guest: another passenger cannot edit');
  await as('p12');
  await expectErr(`select update_guest($1, 'Hacked', null)`, [gid], 'update_guest: pending member cannot edit');
  await as('s1');
  await q(`select update_guest($1, 'Gus Captain', 'Gluten free')`, [gid]);
  assertEq(await guest(), { guest_name: 'Gus Captain', notes: 'Gluten free' }, 'update_guest: captain can edit any guest');

  // delete_bring_item
  await as('p1');
  const own = (await q(`select add_bring_item($1,'Chips',false) as id`, [hs])).rows[0].id;
  await as('p2');
  const theirs = (await q(`select add_bring_item($1,'Salsa',false) as id`, [hs])).rows[0].id;
  const labels = async () => (await q(`select label from bring_items where sail_id=$1 order by label`, [hs])).rows.map((r) => r.label);
  await q(`select delete_bring_item($1)`, [own]); // p2 deleting p1's item is silently a no-op
  assertEq(await labels(), ['Chips', 'Salsa'], 'delete_bring_item: other passenger cannot delete');
  await as('p1');
  await q(`select delete_bring_item($1)`, [own]);
  assertEq(await labels(), ['Salsa'], 'delete_bring_item: creator deletes own item');
  await as('p12');
  await q(`select delete_bring_item($1)`, [theirs]);
  assertEq(await labels(), ['Salsa'], 'delete_bring_item: pending member cannot delete');
  await as('s1');
  await q(`select delete_bring_item($1)`, [theirs]);
  assertEq(await labels(), [], 'delete_bring_item: captain deletes any item');
  await q(`select delete_bring_item(gen_random_uuid())`);
  console.log('ok delete_bring_item: unknown id is a no-op');
}

console.log(process.exitCode ? 'SOME TESTS FAILED' : 'ALL PASSED');
