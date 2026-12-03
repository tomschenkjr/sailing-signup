#!/usr/bin/env node
// MCP server for managing Sailing Signup from Claude or another agent.
// Runs locally over stdio with the Supabase service-role key, acting as one captain.
// (In the database, captains have role = 'sailor'.)
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SAILOR_EMAIL (the captain this server acts as)
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const sailorEmail = process.env.SAILOR_EMAIL;
if (!url || !key || !sailorEmail) {
  console.error('Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and SAILOR_EMAIL');
  process.exit(1);
}

const admin = createClient(url, key, { auth: { persistSession: false } });
const { data: actor, error: actorErr } = await admin.from('profiles')
  .select('id, full_name, role, status').ilike('email', sailorEmail).maybeSingle();
if (actorErr || !actor || actor.role !== 'sailor' || actor.status !== 'approved') {
  console.error(`SAILOR_EMAIL ${sailorEmail} must be an approved captain in the app`);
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

type Profile = { id: string; email: string; full_name: string; role: string; status: string; phone: string | null };

const ok = (value: unknown) => ({ content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] });
const fail = (e: unknown) => ({ isError: true, content: [{ type: 'text' as const, text: (e as Error).message ?? String(e) }] });
const wrap = <A>(fn: (a: A) => Promise<unknown>) => async (a: A) => { try { return ok(await fn(a)); } catch (e) { return fail(e); } };

async function rpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
}

async function people(): Promise<Profile[]> {
  const { data, error } = await admin.from('profiles').select('id, email, full_name, role, status, phone');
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

async function signupFor(sailId: string, person: string) {
  const p = await findPerson(person);
  const { data } = await admin.from('signups').select('id, status').eq('sail_id', sailId).eq('user_id', p.id).maybeSingle();
  if (!data) throw new Error(`${p.full_name || p.email} isn't signed up for that sail`);
  return { person: p, signup: data as { id: string; status: string } };
}

async function sailDetail(sailId: string) {
  const [sail, crew, signups, items, msgs, fc, all, opts, prefs] = await Promise.all([
    admin.from('sail_summary').select('*').eq('id', sailId).maybeSingle(),
    admin.from('sail_sailors').select('sailor_id').eq('sail_id', sailId),
    admin.from('signups').select('*').eq('sail_id', sailId).order('position'),
    admin.from('bring_items').select('*').eq('sail_id', sailId),
    admin.from('announcements').select('*').eq('sail_id', sailId).order('created_at'),
    admin.from('forecasts').select('*').eq('sail_id', sailId).maybeSingle(),
    people(),
    admin.from('preference_options').select('id, label'),
    admin.from('profile_preferences').select('user_id, option_id'),
  ]);
  if (!sail.data) throw new Error('Sail not found');
  const optLabel = new Map((opts.data ?? []).map((o) => [o.id, o.label]));
  const prefsOf = (id: string) => (prefs.data ?? []).filter((p) => p.user_id === id).map((p) => optLabel.get(p.option_id)).filter(Boolean);
  const name = (id: string | null) => all.find((p) => p.id === id)?.full_name || all.find((p) => p.id === id)?.email || null;
  const s = sail.data;
  const g = (signups.data ?? []) as { user_id: string; status: string; added_by: string | null }[];
  return {
    id: s.id, title: s.title, when: `${when(s.starts_at)} – ${when(s.ends_at)}`,
    starts_at: s.starts_at, ends_at: s.ends_at, status: s.status, event_tag: s.event_tag,
    details: s.details, bring_note: s.bring_note,
    seats: { max_aboard: 12, captains: s.sailor_count, held: s.held_seats, passenger_capacity: s.passenger_capacity,
      confirmed: s.confirmed_count, open: Math.max(0, s.passenger_capacity - s.confirmed_count), waitlist: s.waitlist_count },
    captains: (crew.data ?? []).map((r) => name(r.sailor_id)),
    passengers: g.filter((x) => x.status === 'confirmed').map((x) => ({ name: name(x.user_id), preferences: prefsOf(x.user_id), invited_by: x.added_by && x.added_by !== x.user_id ? name(x.added_by) : undefined })),
    waitlist: g.filter((x) => x.status === 'waitlist').map((x) => name(x.user_id)),
    bring_items: (items.data ?? []).map((i) => ({ item: i.label, claimed_by: name(i.claimed_by) })),
    messages: (msgs.data ?? []).map((m) => ({ id: m.id, from: name(m.author_id), at: when(m.created_at), body: m.body, edited: Boolean(m.edited_at) })),
    weather: fc.data ?? 'Forecast appears about 7 days out',
  };
}

const server = new McpServer({ name: 'sailing-signup', version: '0.1.0' });
const sailId = z.string().uuid().describe('Sail id (from list_sails)');
const person = z.string().describe('Email or name of the person');

server.registerTool('list_sails', {
  description: 'List sails with seat counts and weather verdicts. Defaults to upcoming sails.',
  inputSchema: { include_past: z.boolean().optional(), include_cancelled: z.boolean().optional() },
}, wrap(async ({ include_past, include_cancelled }) => {
  let q = admin.from('sail_summary').select('*').order('starts_at');
  if (!include_past) q = q.gte('ends_at', new Date().toISOString());
  if (!include_cancelled) q = q.eq('status', 'scheduled');
  const [{ data, error }, fc] = await Promise.all([q, admin.from('forecasts').select('sail_id, verdict')]);
  if (error) throw error;
  const verdicts = new Map((fc.data ?? []).map((f) => [f.sail_id, f.verdict]));
  return (data ?? []).map((s) => ({
    id: s.id, title: s.title, when: when(s.starts_at), event: s.event_tag, status: s.status,
    open_seats: Math.max(0, s.passenger_capacity - s.confirmed_count), passengers: `${s.confirmed_count}/${s.passenger_capacity}`,
    held: s.held_seats, waitlist: s.waitlist_count, weather: verdicts.get(s.id) ?? null,
  }));
}));

server.registerTool('get_sail', {
  description: 'Full detail for one sail: captains, passengers (with their preferences), holds, waitlist, bring list, messages, weather.',
  inputSchema: { sail_id: sailId },
}, wrap(async ({ sail_id }) => sailDetail(sail_id)));

server.registerTool('create_sail', {
  description: 'Post a new sail. By default emails every member who gets sail alerts, puts all captains aboard and holds 1 seat.',
  inputSchema: {
    starts_at: z.string().describe('Start time, ISO 8601 with offset, e.g. 2027-06-12T17:30:00-05:00'),
    hours: z.number().positive().max(12).default(3).describe('Length in hours'),
    title: z.string().default('Sail'),
    event_tag: z.string().optional().describe('e.g. Boatmakase, Fireworks, Air & Water Show'),
    details: z.string().optional(),
    bring_items: z.array(z.string()).optional().describe('What to bring, one item each, e.g. ["Rosé", "Swimsuits"]'),
    notify: z.boolean().default(true).describe('Email members about the new sail'),
    held_seats: z.number().int().min(0).max(12).default(1),
    captains: z.array(z.string()).optional().describe('Emails or names of captains aboard; omit for all captains'),
  },
}, wrap(async (a) => {
  const start = new Date(a.starts_at);
  if (Number.isNaN(start.getTime())) throw new Error('starts_at is not a valid date');
  const sailorIds = a.captains ? await Promise.all(a.captains.map(async (s) => (await findPerson(s)).id)) : null;
  const id = await rpc('create_sail', {
    p_title: a.title, p_starts_at: start.toISOString(),
    p_ends_at: new Date(start.getTime() + a.hours * 3600_000).toISOString(),
    p_event_tag: a.event_tag ?? null, p_details: a.details ?? null, p_bring_note: null,
    p_held_seats: a.held_seats, p_sailor_ids: sailorIds, p_notify: a.notify, p_bring_items: a.bring_items ?? [],
  });
  return sailDetail(id as string);
}));

server.registerTool('update_sail', {
  description: 'Change a sail’s title, time, event tag or details. Only the fields given change. Use add_bring_item for the bring list.',
  inputSchema: {
    sail_id: sailId, title: z.string().optional(), starts_at: z.string().optional(), ends_at: z.string().optional(),
    event_tag: z.string().optional().describe('Empty string clears it'), details: z.string().optional(),
  },
}, wrap(async (a) => {
  const { data: s, error } = await admin.from('sails').select('*').eq('id', a.sail_id).single();
  if (error) throw error;
  await rpc('update_sail', {
    p_sail: a.sail_id, p_title: a.title ?? s.title,
    p_starts_at: a.starts_at ? new Date(a.starts_at).toISOString() : s.starts_at,
    p_ends_at: a.ends_at ? new Date(a.ends_at).toISOString() : s.ends_at,
    p_event_tag: a.event_tag ?? s.event_tag, p_details: a.details ?? s.details, p_bring_note: s.bring_note,
  });
  return sailDetail(a.sail_id);
}));

server.registerTool('cancel_sail', {
  description: 'Cancel a sail. Emails everyone on it.', inputSchema: { sail_id: sailId },
}, wrap(async ({ sail_id }) => { await rpc('cancel_sail', { p_sail: sail_id }); return 'Cancelled.'; }));

server.registerTool('set_captain_aboard', {
  description: 'Add or remove a captain from a sail. Removing frees a seat for the waitlist.',
  inputSchema: { sail_id: sailId, captain: person, aboard: z.boolean() },
}, wrap(async ({ sail_id, captain, aboard }) => {
  const p = await findPerson(captain);
  await rpc('set_sailor_aboard', { p_sail: sail_id, p_sailor: p.id, p_aboard: aboard });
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

server.registerTool('promote', {
  description: 'Move someone from the waitlist onto the boat (needs an open seat).',
  inputSchema: { sail_id: sailId, person },
}, wrap(async ({ sail_id, person: who }) => {
  const { signup } = await signupFor(sail_id, who);
  await rpc('promote', { p_signup: signup.id });
  return sailDetail(sail_id);
}));

server.registerTool('demote', {
  description: 'Move a passenger to the front of the waitlist; their seat becomes a held seat.',
  inputSchema: { sail_id: sailId, person },
}, wrap(async ({ sail_id, person: who }) => {
  const { signup } = await signupFor(sail_id, who);
  await rpc('demote', { p_signup: signup.id });
  return sailDetail(sail_id);
}));

server.registerTool('remove_passenger', {
  description: 'Remove someone from a sail (boat or waitlist). Their seat goes to the waitlist.',
  inputSchema: { sail_id: sailId, person },
}, wrap(async ({ sail_id, person: who }) => {
  const { signup } = await signupFor(sail_id, who);
  await rpc('remove_signup', { p_signup: signup.id });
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
  description: 'List member accounts, optionally only pending ones waiting for approval.',
  inputSchema: { status: z.enum(['pending', 'approved', 'rejected']).optional() },
}, wrap(async ({ status }) => (await people())
  .filter((p) => !status || p.status === status)
  .map((p) => ({ name: p.full_name, email: p.email, phone: p.phone, role: p.role === 'sailor' ? 'captain' : 'passenger', status: p.status }))));

server.registerTool('set_account_status', {
  description: 'Approve, decline or reset an account.',
  inputSchema: { person, status: z.enum(['approved', 'rejected', 'pending']) },
}, wrap(async ({ person: who, status }) => {
  const p = await findPerson(who);
  await rpc('set_account_status', { p_user: p.id, p_status: status });
  return `${p.full_name || p.email} is now ${status}.`;
}));

server.registerTool('set_role', {
  description: 'Make someone a captain (admin) or a passenger.',
  inputSchema: { person, role: z.enum(['captain', 'passenger']) },
}, wrap(async ({ person: who, role }) => {
  const p = await findPerson(who);
  await rpc('set_role', { p_user: p.id, p_role: role === 'captain' ? 'sailor' : 'passenger' });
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
