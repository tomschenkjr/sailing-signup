#!/usr/bin/env node
// MCP server for managing Sailing Signup from Claude or another agent.
// Runs locally over stdio with the Supabase service-role key, acting as one captain.
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and the captain this server acts as:
//      CAPTAIN_USER_ID (their account id, which survives email changes, #30) or CAPTAIN_EMAIL
//      (SAILOR_EMAIL is still accepted from older configs)
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const captainId = process.env.CAPTAIN_USER_ID?.trim();
const captainEmail = process.env.CAPTAIN_EMAIL ?? process.env.SAILOR_EMAIL;
if (!url || !key || !(captainId || captainEmail)) {
  console.error('Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and CAPTAIN_USER_ID (or CAPTAIN_EMAIL)');
  process.exit(1);
}

const admin = createClient(url, key, { auth: { persistSession: false } });
const actorQuery = admin.from('profiles').select('id, full_name, role, status');
const { data: actor, error: actorErr } = await (captainId ? actorQuery.eq('id', captainId) : actorQuery.ilike('email', captainEmail!)).maybeSingle();
if (actorErr || !actor || actor.role !== 'captain' || actor.status !== 'approved') {
  console.error(`${captainId ? `CAPTAIN_USER_ID ${captainId}` : `CAPTAIN_EMAIL ${captainEmail}`} must be an approved captain in the app`);
  process.exit(1);
}
// Every write is attributed to this captain via the x-acting-user header.
const db: SupabaseClient = createClient(url, key, {
  auth: { persistSession: false },
  global: { headers: { 'x-acting-user': actor!.id } },
});

const TZ = 'America/Chicago';
const when = (iso: string) => new Date(iso).toLocaleString('en-US', {
  timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

type Profile = {
  id: string; email: string; full_name: string; role: string; status: string; phone: string | null; previous_emails: string[];
  notify_new_sails: boolean; notify_my_seat: boolean; notify_chat: boolean; notify_announcements: boolean;
  sailing_experience: string | null; seasickness: string | null; dietary_note: string | null; setup_completed_at: string | null;
};

/** The profile-setup answers captains see (#63). Experience: never | a_few | regular | crew. Seasickness: never | sometimes | often | unsure. */
const setupFields = (p: Profile) => ({
  sailing_experience: p.sailing_experience, seasickness: p.seasickness, dietary_note: p.dietary_note,
  setup_done: Boolean(p.setup_completed_at),
});

const ok = (value: unknown) => ({ content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] });
const fail = (e: unknown) => ({ isError: true, content: [{ type: 'text' as const, text: (e as Error).message ?? String(e) }] });
const wrap = <A>(fn: (a: A) => Promise<unknown>) => async (a: A) => { try { return ok(await fn(a)); } catch (e) { return fail(e); } };

async function rpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
}

async function people(): Promise<Profile[]> {
  const { data, error } = await admin.from('profiles').select('id, email, full_name, role, status, phone, previous_emails, notify_new_sails, notify_my_seat, notify_chat, notify_announcements, sailing_experience, seasickness, dietary_note, setup_completed_at');
  if (error) throw error;
  return data as Profile[];
}

/** Resolve an email or (partial) name to exactly one person. */
async function findPerson(query: string): Promise<Profile> {
  const q = query.trim().toLowerCase();
  const all = await people();
  const exact = all.filter((p) => p.email.toLowerCase() === q || p.full_name.toLowerCase() === q);
  const matches = exact.length ? exact : all.filter((p) => p.full_name.toLowerCase().includes(q) || p.email.toLowerCase().includes(q));
  if (matches.length === 1) return matches[0];
  if (!matches.length) throw new Error(`No one matches "${query}"`);
  throw new Error(`"${query}" matches several people: ${matches.map((p) => `${p.full_name || '?'} <${p.email}>`).join(', ')}`);
}

/** A member's signup, or a guest's (matched by guest name) on one sail. */
async function signupFor(sailId: string, person: string) {
  const { data: guests } = await admin.from('signups').select('id, status, guest_name')
    .eq('sail_id', sailId).ilike('guest_name', person.trim());
  if (guests?.length === 1) return { label: guests[0].guest_name as string, guest: true, signup: guests[0] as { id: string; status: string } };
  const p = await findPerson(person);
  const { data } = await admin.from('signups').select('id, status').eq('sail_id', sailId).eq('user_id', p.id).maybeSingle();
  if (!data) throw new Error(`${p.full_name || p.email} isn't signed up for that sail`);
  return { label: p.full_name || p.email, guest: false, signup: data as { id: string; status: string } };
}

async function sailDetail(sailId: string) {
  const [sail, crew, signups, items, msgs, fc, all, opts, prefs, notes, events, windows] = await Promise.all([
    admin.from('sail_summary').select('*').eq('id', sailId).maybeSingle(),
    admin.from('sail_captains').select('captain_id').eq('sail_id', sailId),
    admin.from('signups').select('*').eq('sail_id', sailId).order('position'),
    admin.from('bring_items').select('*').eq('sail_id', sailId),
    admin.from('announcements').select('*').eq('sail_id', sailId).order('created_at'),
    admin.from('forecasts').select('*').eq('sail_id', sailId).maybeSingle(),
    people(),
    admin.from('preference_options').select('id, label'),
    admin.from('profile_preferences').select('user_id, option_id'),
    admin.from('guest_details').select('signup_id, notes'),
    admin.from('event_types').select('name, description'),
    admin.from('sail_windows').select('tier2_at, tier3_at').eq('sail_id', sailId).maybeSingle(),
  ]);
  if (!sail.data) throw new Error('Sail not found');
  const optLabel = new Map((opts.data ?? []).map((o) => [o.id, o.label]));
  const prefsOf = (id: string) => (prefs.data ?? []).filter((p) => p.user_id === id).map((p) => optLabel.get(p.option_id)).filter(Boolean);
  // People who left the app (#53) keep their past seats with no account behind them.
  const name = (id: string | null) => (id ? all.find((p) => p.id === id)?.full_name || all.find((p) => p.id === id)?.email || null : 'Former member');
  const s = sail.data;
  const g = (signups.data ?? []) as { id: string; user_id: string | null; host_user_id: string | null; guest_name: string | null; status: string; added_by: string | null; confirmed_at: string | null }[];
  const noteOf = (id: string) => (notes.data ?? []).find((n) => n.signup_id === id)?.notes ?? undefined;
  const answersOf = (id: string) => {
    const p = all.find((a) => a.id === id);
    return p ? { sailing_experience: p.sailing_experience, seasickness: p.seasickness, dietary_note: p.dietary_note } : {};
  };
  const person = (x: (typeof g)[number]) => x.guest_name
    ? { name: x.guest_name, guest_of: x.host_user_id === actor!.id ? `${name(x.host_user_id)} (you)` : name(x.host_user_id), notes: noteOf(x.id) }
    : { name: name(x.user_id), preferences: x.user_id ? prefsOf(x.user_id) : [], ...(x.user_id ? answersOf(x.user_id) : {}), invited_by: x.added_by && x.added_by !== x.user_id ? name(x.added_by) : undefined };
  return {
    id: s.id, title: s.title, when: `${when(s.starts_at)} – ${when(s.ends_at)}`,
    starts_at: s.starts_at, ends_at: s.ends_at, status: s.status, event_tag: s.event_tag,
    event_description: (events.data ?? []).find((e) => e.name === s.event_tag)?.description ?? null,
    location: s.location, details: s.details, bring_note: s.bring_note, guest_limit: s.guest_limit,
    signups_close_at: s.locks_at, lock_hours_before: s.lock_hours_before,
    // Captain-only: when signup opens for tier 2 and tier 3 passengers (tier 1 and captains: at posting). No row means open to all.
    tier_windows: windows.data ? { tier2_opens_at: windows.data.tier2_at, tier3_opens_at: windows.data.tier3_at } : null,
    seats: { max_aboard: 12, captains: s.captain_count, held: s.held_seats, passenger_capacity: s.passenger_capacity,
      confirmed: s.confirmed_count, open: Math.max(0, s.passenger_capacity - s.confirmed_count), waitlist: s.waitlist_count },
    captains: (crew.data ?? []).map((r) => name(r.captain_id)),
    passengers: g.filter((x) => x.status === 'confirmed').map((x) => ({ ...person(x), confirmed: x.confirmed_at ? when(x.confirmed_at) : undefined })),
    waitlist: g.filter((x) => x.status === 'waitlist').map(person),
    bring_items: (items.data ?? []).map((i) => ({ item: i.label, claimed_by: name(i.claimed_by) })),
    messages: (msgs.data ?? []).map((m) => ({ id: m.id, from: name(m.author_id), at: when(m.created_at), body: m.body, edited: Boolean(m.edited_at) })),
    weather: fc.data ?? 'Forecast appears about 7 days out',
  };
}

const server = new McpServer({ name: 'sailing-signup', version: '0.1.0' });
const sailId = z.string().uuid().describe('Sail id (from list_sails)');
const person = z.string().describe('Email or name of the person (or a guest’s name, for seat moves)');

server.registerTool('list_sails', {
  description: 'List sails with seat counts, weather verdicts and when tier 2 and tier 3 can sign up (tier_windows; null means open to all). Defaults to upcoming sails.',
  inputSchema: { include_past: z.boolean().optional(), include_cancelled: z.boolean().optional() },
}, wrap(async ({ include_past, include_cancelled }) => {
  let q = admin.from('sail_summary').select('*').order('starts_at');
  if (!include_past) q = q.gte('ends_at', new Date().toISOString());
  if (!include_cancelled) q = q.eq('status', 'scheduled');
  const [{ data, error }, fc, win] = await Promise.all([
    q, admin.from('forecasts').select('sail_id, verdict'), admin.from('sail_windows').select('sail_id, tier2_at, tier3_at'),
  ]);
  if (error) throw error;
  const verdicts = new Map((fc.data ?? []).map((f) => [f.sail_id, f.verdict]));
  const windows = new Map((win.data ?? []).map((w) => [w.sail_id, w]));
  return (data ?? []).map((s) => ({
    id: s.id, title: s.title, when: when(s.starts_at), location: s.location, event: s.event_tag, status: s.status,
    open_seats: Math.max(0, s.passenger_capacity - s.confirmed_count), passengers: `${s.confirmed_count}/${s.passenger_capacity}`,
    held: s.held_seats, waitlist: s.waitlist_count, weather: verdicts.get(s.id) ?? null,
    // Added (#75): when tier 2 and tier 3 can sign up; null means open to all.
    tier_windows: (() => { const w = windows.get(s.id); return w ? { tier2_opens_at: w.tier2_at, tier3_opens_at: w.tier3_at } : null; })(),
  }));
}));

server.registerTool('get_sail', {
  description: 'Full detail for one sail: captains, passengers (with their preferences, sailing experience, seasickness and dietary note), holds, waitlist, bring list, messages, weather.',
  inputSchema: { sail_id: sailId },
}, wrap(async ({ sail_id }) => sailDetail(sail_id)));

server.registerTool('get_sail_music', {
  description: 'Favourite music of the people aboard a sail (members with a seat plus the captains aboard; guests have no profile). '
    + 'Returns genre/artist/song counts (typed and imported from connected Spotify/Tidal accounts), most popular first, and each person\'s lists and streaming service. Use this to build the sail\'s playlist.',
  inputSchema: { sail_id: sailId },
}, wrap(async ({ sail_id }) => {
  const summary = await rpc('sail_music', { p_sail: sail_id });
  const [crew, seats, all] = await Promise.all([
    admin.from('sail_captains').select('captain_id').eq('sail_id', sail_id),
    admin.from('signups').select('user_id').eq('sail_id', sail_id).eq('status', 'confirmed').not('user_id', 'is', null),
    people(),
  ]);
  const ids = [...new Set([...(crew.data ?? []).map((r) => r.captain_id as string), ...(seats.data ?? []).map((r) => r.user_id as string)])];
  const inIds = ids.length ? ids : ['00000000-0000-0000-0000-000000000000'];
  const [{ data: music, error }, { data: imported, error: e2 }] = await Promise.all([
    admin.from('profile_music').select('*').in('user_id', inIds),
    admin.from('music_imports').select('user_id, service, genres, artists, songs, synced_at').in('user_id', inIds),
  ]);
  if (error || e2) throw new Error((error ?? e2)!.message);
  const name = (id: string) => all.find((p) => p.id === id)?.full_name || all.find((p) => p.id === id)?.email || id;
  const who = [...new Set([...(music ?? []).map((m) => m.user_id as string), ...(imported ?? []).map((m) => m.user_id as string)])];
  return {
    ...summary,
    people: who.map((id) => {
      const m = (music ?? []).find((x) => x.user_id === id);
      return {
        name: name(id),
        typed: m ? { genres: m.genres, artists: m.artists, songs: m.songs } : null,
        service: m?.service ?? null, service_url: m?.service_url ?? null,
        // Imported from connected Spotify / Tidal accounts (top artists and tracks).
        imported: (imported ?? []).filter((x) => x.user_id === id)
          .map((x) => ({ from: x.service, genres: x.genres, artists: x.artists, songs: x.songs, synced_at: x.synced_at })),
      };
    }),
  };
}));

server.registerTool('create_sail', {
  description: 'Post a new sail. By default emails every member who gets sail alerts, puts all captains aboard and holds 1 seat.',
  inputSchema: {
    starts_at: z.string().describe('Start time, ISO 8601 with offset, e.g. 2027-06-12T17:30:00-05:00'),
    hours: z.number().positive().max(12).default(3).describe('Length in hours'),
    title: z.string().default('Sail'),
    event_tag: z.string().optional().describe('e.g. Boatmakase, Fireworks, Air & Water Show'),
    details: z.string().optional(),
    location: z.string().max(300).optional().describe('Meeting spot, e.g. Burnham Harbor, 500 E Waldron Dr'),
    bring_items: z.array(z.string()).optional().describe('What to bring, one item each, e.g. ["Rosé", "Swimsuits"]'),
    notify: z.boolean().default(true).describe('Email members about the new sail'),
    held_seats: z.number().int().min(0).max(12).default(1),
    captains: z.array(z.string()).optional().describe('Emails or names of captains aboard; omit for all captains'),
    guest_limit: z.number().int().min(0).max(10).optional().describe('Guests each passenger can bring; omit for the captains\' default'),
    lock_hours_before: z.number().int().min(0).max(168).optional().describe('Hours before the start when passengers can no longer sign up (they can still drop out; captains can always add people); omit for the captains\' default (3)'),
    tier2_days: z.number().int().min(0).max(365).optional().describe('Days after posting when tier 2 passengers can sign up; omit for the default (14)'),
    tier3_days: z.number().int().min(0).max(365).optional().describe('Days after posting when tier 3 passengers can sign up (on or after tier 2); omit for the default (21). A sail starting before this opens to everyone at once'),
  },
}, wrap(async (a) => {
  const start = new Date(a.starts_at);
  if (Number.isNaN(start.getTime())) throw new Error('starts_at is not a valid date');
  const captainIds = a.captains ? await Promise.all(a.captains.map(async (s) => (await findPerson(s)).id)) : null;
  const id = await rpc('create_sail', {
    p_title: a.title, p_starts_at: start.toISOString(),
    p_ends_at: new Date(start.getTime() + a.hours * 3600_000).toISOString(),
    p_event_tag: a.event_tag ?? null, p_details: a.details ?? null, p_bring_note: null,
    p_held_seats: a.held_seats, p_captain_ids: captainIds, p_notify: a.notify, p_bring_items: a.bring_items ?? [],
    p_guest_limit: a.guest_limit ?? null, p_location: a.location ?? null,
    p_tier2_days: a.tier2_days ?? null, p_tier3_days: a.tier3_days ?? null,
  });
  if (a.lock_hours_before !== undefined) await rpc('set_sail_lock_hours', { p_sail: id, p_hours: a.lock_hours_before });
  return sailDetail(id as string);
}));

server.registerTool('update_sail', {
  description: 'Change a sail’s title, time, location, event tag or details. Only the fields given change. Use add_bring_item for the bring list.',
  inputSchema: {
    sail_id: sailId, title: z.string().optional(), starts_at: z.string().optional(), ends_at: z.string().optional(),
    event_tag: z.string().optional().describe('Empty string clears it'), details: z.string().optional(),
    location: z.string().max(300).optional().describe('Meeting spot. Empty string clears it'),
    guest_limit: z.number().int().min(0).max(10).optional(),
    lock_hours_before: z.number().int().min(0).max(168).nullable().optional().describe('Hours before the start when sign-ups close for this sail. null returns it to the captains\' default; omit to leave it as is'),
  },
}, wrap(async (a) => {
  const { data: s, error } = await admin.from('sails').select('*').eq('id', a.sail_id).single();
  if (error) throw error;
  await rpc('update_sail', {
    p_sail: a.sail_id, p_title: a.title ?? s.title,
    p_starts_at: a.starts_at ? new Date(a.starts_at).toISOString() : s.starts_at,
    p_ends_at: a.ends_at ? new Date(a.ends_at).toISOString() : s.ends_at,
    p_event_tag: a.event_tag ?? s.event_tag, p_details: a.details ?? s.details, p_bring_note: s.bring_note,
    p_guest_limit: a.guest_limit ?? null, p_location: a.location ?? null,
  });
  if (a.lock_hours_before !== undefined) await rpc('set_sail_lock_hours', { p_sail: a.sail_id, p_hours: a.lock_hours_before });
  return sailDetail(a.sail_id);
}));

server.registerTool('open_sail_to_all', {
  description: 'Open a sail to every passenger now, ending any early-access windows by tier. Captains can always sign up regardless.',
  inputSchema: { sail_id: sailId },
}, wrap(async ({ sail_id }) => { await rpc('open_sail_to_all', { p_sail: sail_id }); return sailDetail(sail_id); }));

server.registerTool('cancel_sail', {
  description: 'Cancel a sail. Emails everyone on it.', inputSchema: { sail_id: sailId },
}, wrap(async ({ sail_id }) => { await rpc('cancel_sail', { p_sail: sail_id }); return 'Cancelled.'; }));

server.registerTool('set_captain_aboard', {
  description: 'Add or remove a captain from a sail. Removing also removes their guests; held seats their guests used become holds again, other seats go to the waitlist.',
  inputSchema: { sail_id: sailId, captain: person, aboard: z.boolean() },
}, wrap(async ({ sail_id, captain, aboard }) => {
  const p = await findPerson(captain);
  await rpc('set_captain_aboard', { p_sail: sail_id, p_captain: p.id, p_aboard: aboard });
  return sailDetail(sail_id);
}));

server.registerTool('add_guest', {
  description: 'Bring a guest on a sail you are captaining (#27). Takes a held seat if one is left, then an open seat, '
    + 'otherwise the waitlist. Same per-sail guest limit as passengers. Remove one with remove_passenger and the guest’s name.',
  inputSchema: {
    sail_id: sailId,
    name: z.string().min(1).describe('The guest’s name'),
    notes: z.string().max(300).optional().describe('Notes only the host and captains see, e.g. dietary'),
  },
}, wrap(async ({ sail_id, name, notes }) => {
  await rpc('add_guest', { p_sail: sail_id, p_name: name, p_notes: notes ?? null });
  return sailDetail(sail_id);
}));

server.registerTool('add_hold', {
  description: 'Hold one more seat for a captain’s guest (needs an open seat).', inputSchema: { sail_id: sailId },
}, wrap(async ({ sail_id }) => { await rpc('add_hold', { p_sail: sail_id }); return sailDetail(sail_id); }));

server.registerTool('release_hold', {
  description: 'Release one held seat; it goes to the next person on the waitlist.', inputSchema: { sail_id: sailId },
}, wrap(async ({ sail_id }) => { await rpc('release_hold', { p_sail: sail_id }); return sailDetail(sail_id); }));

server.registerTool('fill_hold', {
  description: 'Give a held seat to a specific approved member (they get an email).',
  inputSchema: { sail_id: sailId, person },
}, wrap(async ({ sail_id, person: who }) => {
  const p = await findPerson(who);
  await rpc('fill_hold', { p_sail: sail_id, p_user: p.id });
  return sailDetail(sail_id);
}));

server.registerTool('move_to_boat', {
  description: 'Move someone from the waitlist onto the boat (needs an open seat).',
  inputSchema: { sail_id: sailId, person },
}, wrap(async ({ sail_id, person: who }) => {
  const { signup } = await signupFor(sail_id, who);
  await rpc('move_to_boat', { p_signup: signup.id });
  return sailDetail(sail_id);
}));

server.registerTool('move_to_waitlist', {
  description: 'Move a passenger to the front of the waitlist; their seat becomes a held seat.',
  inputSchema: { sail_id: sailId, person },
}, wrap(async ({ sail_id, person: who }) => {
  const { signup } = await signupFor(sail_id, who);
  await rpc('move_to_waitlist', { p_signup: signup.id });
  return sailDetail(sail_id);
}));

server.registerTool('remove_passenger', {
  description: 'Remove a passenger or guest from a sail (boat or waitlist). Removing a member also removes their guests. Seats go to the waitlist.',
  inputSchema: { sail_id: sailId, person: person.describe('Member email or name, or a guest’s name') },
}, wrap(async ({ sail_id, person: who }) => {
  const { signup, guest } = await signupFor(sail_id, who);
  await rpc(guest ? 'remove_guest' : 'remove_signup', { p_signup: signup.id });
  return sailDetail(sail_id);
}));

server.registerTool('post_announcement', {
  description: 'Email a message to everyone on one sail (give sail_id) or to all members (omit sail_id).',
  inputSchema: { message: z.string().min(1), sail_id: sailId.optional() },
}, wrap(async ({ message, sail_id }) => {
  await rpc('post_message', { p_sail: sail_id ?? null, p_body: message });
  return sail_id ? 'Sent to everyone on that sail.' : 'Sent to all members.';
}));

server.registerTool('add_bring_item', {
  description: 'Add an item to a sail’s bring list (e.g. "Rosé", "Ice").',
  inputSchema: { sail_id: sailId, item: z.string().min(1) },
}, wrap(async ({ sail_id, item }) => { await rpc('add_bring_item', { p_sail: sail_id, p_label: item, p_claim: false }); return sailDetail(sail_id); }));

server.registerTool('list_accounts', {
  description: 'List member accounts, optionally only pending ones waiting for approval. Passengers show their tier (1-3, captains only).',
  inputSchema: { status: z.enum(['pending', 'approved', 'rejected']).optional() },
}, wrap(async ({ status }) => {
  const [all, tiers] = await Promise.all([people(), admin.from('member_tiers').select('user_id, tier')]);
  const tierOf = new Map((tiers.data ?? []).map((t) => [t.user_id as string, t.tier as number]));
  return all
  .filter((p) => !status || p.status === status)
  .map((p) => ({
    tier: p.role === 'passenger' ? tierOf.get(p.id) ?? null : undefined,
    id: p.id, name: p.full_name, email: p.email, previous_emails: p.previous_emails ?? [], phone: p.phone, role: p.role, status: p.status,
    emails: { new_sails: p.notify_new_sails, my_seat: p.notify_my_seat, chat: p.notify_chat, announcements: p.notify_announcements },
    ...setupFields(p),
  }));
}));

const tier = z.number().int().min(1).max(3);

server.registerTool('set_account_status', {
  description: 'Approve, decline or reset an account. When approving a passenger, give their tier (1, 2 or 3; default 3).',
  inputSchema: { person, status: z.enum(['approved', 'rejected', 'pending']), tier: tier.optional() },
}, wrap(async ({ person: who, status, tier: t }) => {
  const p = await findPerson(who);
  if (status === 'approved' && p.role === 'passenger' && t) await rpc('approve_member', { p_user: p.id, p_tier: t });
  else await rpc('set_account_status', { p_user: p.id, p_status: status });
  return `${p.full_name || p.email} is now ${status}${status === 'approved' && p.role === 'passenger' ? ` (tier ${t ?? 'unchanged, 3 if new'})` : ''}.`;
}));

server.registerTool('set_tier', {
  description: 'Set a passenger’s tier: 1, 2 or 3. Tiers are visible to captains only.',
  inputSchema: { person, tier },
}, wrap(async ({ person: who, tier: t }) => {
  const p = await findPerson(who);
  await rpc('set_tier', { p_user: p.id, p_tier: t });
  return `${p.full_name || p.email} is now tier ${t}.`;
}));

server.registerTool('set_role', {
  description: 'Make someone a captain (admin) or a passenger.',
  inputSchema: { person, role: z.enum(['captain', 'passenger']) },
}, wrap(async ({ person: who, role }) => {
  const p = await findPerson(who);
  await rpc('set_role', { p_user: p.id, p_role: role });
  return `${p.full_name || p.email} is now a ${role}.`;
}));

server.registerTool('list_announcements', {
  description: 'Recent announcements to all members (newest first), with ids for edit/delete.',
  inputSchema: { limit: z.number().int().min(1).max(50).default(10) },
}, wrap(async ({ limit }) => {
  const [{ data, error }, all] = await Promise.all([
    admin.from('announcements').select('*').is('sail_id', null).order('created_at', { ascending: false }).limit(limit),
    people(),
  ]);
  if (error) throw error;
  return (data ?? []).map((m) => ({ id: m.id, from: all.find((p) => p.id === m.author_id)?.full_name ?? null, at: when(m.created_at), body: m.body, edited: Boolean(m.edited_at) }));
}));

server.registerTool('edit_announcement', {
  description: 'Change the text of an announcement or sail message this captain wrote. No new email is sent.',
  inputSchema: { message_id: z.string().uuid(), message: z.string().min(1) },
}, wrap(async ({ message_id, message }) => { await rpc('edit_message', { p_id: message_id, p_body: message }); return 'Updated.'; }));

server.registerTool('delete_announcement', {
  description: 'Delete an announcement or sail message (captains can delete any).',
  inputSchema: { message_id: z.string().uuid() },
}, wrap(async ({ message_id }) => { await rpc('delete_message', { p_id: message_id }); return 'Deleted.'; }));

await server.connect(new StdioServerTransport());
