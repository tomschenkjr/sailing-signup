import { useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import { navigate } from '../lib/router';
import { displayName, fmtDay, fmtRange } from '../lib/format';
import type {
  Announcement, BringItem, Forecast, GuestDetail, Member, MusicCount, PreferenceOption, ProfilePreference, Sail, SailMusic, Signup,
} from '../lib/types';
import { ChipInput, ErrorNote, MessageItem, Section, useLoader, WeatherPanel } from '../components';
import { PlanYourDay } from '../plan';

interface GuestDraft { name: string; notes: string }

export default function SailDetail({ sailId }: { sailId: string }) {
  const { profile, isCaptain } = useSession();
  const me = profile!.id;
  const [newItems, setNewItems] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [fillWith, setFillWith] = useState('');
  const [addCaptain, setAddCaptain] = useState('');
  const [joining, setJoining] = useState(false);
  const [drafts, setDrafts] = useState<GuestDraft[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [editingGuest, setEditingGuest] = useState<string | null>(null);
  const [guestDraft, setGuestDraft] = useState<GuestDraft>({ name: '', notes: '' });

  const { data, error, setError, busy, act } = useLoader(async () => {
    const [sail, crew, signups, members, items, msgs, fc, opts, prefs, notes, events, music] = await Promise.all([
      supabase.from('sail_summary').select('*').eq('id', sailId).maybeSingle(),
      supabase.from('sail_captains').select('captain_id').eq('sail_id', sailId),
      supabase.from('signups').select('*').eq('sail_id', sailId).order('position'),
      supabase.from('member_directory').select('*'),
      supabase.from('bring_items').select('*').eq('sail_id', sailId).order('created_at'),
      supabase.from('announcements').select('*').eq('sail_id', sailId).order('created_at'),
      supabase.from('forecasts').select('*').eq('sail_id', sailId).maybeSingle(),
      supabase.from('preference_options').select('id, label').order('label'),
      supabase.from('profile_preferences').select('user_id, option_id'),   // captains see all; others only their own
      supabase.from('guest_details').select('signup_id, notes'),           // captains see all; hosts their own
      supabase.from('event_types').select('name, description'),
      supabase.rpc('sail_music', { p_sail: sailId }),                      // errors for people not on the sail
    ]);
    if (sail.error) throw sail.error;
    const optLabel = new Map(((opts.data ?? []) as PreferenceOption[]).map((o) => [o.id, o.label]));
    const prefsByUser = new Map<string, string[]>();
    for (const p of (prefs.data ?? []) as ProfilePreference[]) {
      const label = optLabel.get(p.option_id);
      if (label) prefsByUser.set(p.user_id, [...(prefsByUser.get(p.user_id) ?? []), label]);
    }
    const s = sail.data as Sail | null;
    return {
      sail: s,
      crew: (crew.data ?? []).map((r: { captain_id: string }) => r.captain_id),
      signups: (signups.data ?? []) as Signup[],
      members: new Map(((members.data ?? []) as Member[]).map((m) => [m.id, m])),
      allMembers: (members.data ?? []) as Member[],
      items: (items.data ?? []) as BringItem[],
      msgs: (msgs.data ?? []) as Announcement[],
      forecast: fc.data as Forecast | null,
      prefsByUser,
      guestNotes: new Map(((notes.data ?? []) as GuestDetail[]).map((g) => [g.signup_id, g.notes])),
      music: music.error ? null : (music.data as SailMusic),
      eventDescription: s?.event_tag
        ? ((events.data ?? []) as { name: string; description: string | null }[]).find((e) => e.name === s.event_tag)?.description ?? null
        : null,
    };
  }, [sailId]);

  if (!data) return <div className="stack"><ErrorNote error={error} onClose={() => setError(null)} /><p className="muted">Loading…</p></div>;
  if (!data.sail) return <div className="card">This sail doesn’t exist anymore. <a href="#/">Back to sails</a></div>;

  const s = data.sail;
  const name = (id: string | null) => displayName(id ? data.members.get(id) : null);
  const who = (g: Signup) => g.guest_name ?? name(g.user_id);
  const confirmed = data.signups.filter((g) => g.status === 'confirmed');
  const waitlist = data.signups.filter((g) => g.status === 'waitlist');
  const mine = data.signups.find((g) => g.user_id === me);
  const myGuests = data.signups.filter((g) => g.host_user_id === me);
  const captaining = data.crew.includes(me);
  const onRoster = captaining || Boolean(mine);
  const cancelled = s.status === 'cancelled';
  const past = new Date(s.ends_at) < new Date();
  const open = Math.max(0, s.passenger_capacity - s.confirmed_count);
  const captainsNotAboard = data.allMembers.filter((m) => m.role === 'captain' && !data.crew.includes(m.id));
  const fillCandidates = data.allMembers.filter((m) =>
    !data.crew.includes(m.id) && !confirmed.some((g) => g.user_id === m.id));
  const waitPos = (id: string) => waitlist.findIndex((g) => g.id === id) + 1;

  // Preferences and guest notes: captains see everyone's (enforced by the database).
  const tags = (g: Signup) => {
    if (!isCaptain) return null;
    const list = g.user_id ? data.prefsByUser.get(g.user_id) ?? [] : [];
    const note = g.guest_name ? data.guestNotes.get(g.id) : null;
    if (!list.length && !note) return null;
    return <span className="chips inline">{list.map((l) => <span key={l} className="chip pref">{l}</span>)}{note && <span className="chip pref">{note}</span>}</span>;
  };
  const headsUp = (() => {
    if (!isCaptain) return null;
    const counts = new Map<string, number>();
    for (const g of confirmed) for (const l of (g.user_id ? data.prefsByUser.get(g.user_id) : []) ?? []) counts.set(l, (counts.get(l) ?? 0) + 1);
    const guestNotes = confirmed.filter((g) => g.guest_name && data.guestNotes.get(g.id)).length;
    const parts = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([l, n]) => `${n} ${l.toLowerCase()}`);
    if (guestNotes) parts.push(`${guestNotes} guest note${guestNotes === 1 ? '' : 's'}`);
    return parts.join(' · ');
  })();

  const join = () => act(async () => {
    const r = await rpc<{ status: string; guests_seated: number; guests_waiting: number }>('join_sail', {
      p_sail: s.id, p_guests: drafts.filter((d) => d.name.trim()).map((d) => ({ name: d.name.trim(), notes: d.notes.trim() })),
    });
    const parts = [r.status === 'confirmed' ? 'You’re on the boat.' : 'You’re on the waitlist.'];
    if (r.guests_seated) parts.push(`${r.guests_seated} guest${r.guests_seated === 1 ? '' : 's'} on the boat.`);
    if (r.guests_waiting) parts.push(`${r.guests_waiting} guest${r.guests_waiting === 1 ? '' : 's'} on the waitlist.`);
    setNotice(parts.join(' '));
    setJoining(false); setDrafts([]);
  });

  return (
    <div className="stack">
      <a href="#/" className="link small">← All sails</a>
      <ErrorNote error={error} onClose={() => setError(null)} />

      <section className="card">
        <div className="row wrap gap-s">
          <h2 className="m0">{s.title}</h2>
          {s.event_tag && <span className="badge event">{s.event_tag}</span>}
          {cancelled && <span className="badge warn">Cancelled</span>}
        </div>
        {data.eventDescription && <p className="event-desc small m0">{data.eventDescription}</p>}
        <p className="muted">{fmtRange(s.starts_at, s.ends_at)}</p>
        {s.details && <p className="pre">{s.details}</p>}
        <p className="small muted">
          {s.captain_count} captains · {s.passenger_capacity} passenger seats
          {isCaptain && s.held_seats > 0 && ` · ${s.held_seats} held`} · 12 max aboard
          {s.guest_limit > 0 && ` · up to ${s.guest_limit} guest${s.guest_limit === 1 ? '' : 's'} each`}
        </p>
        {isCaptain && !cancelled && (
          <div className="row wrap gap-s">
            <button className="secondary" onClick={() => navigate(`/sail/${s.id}/edit`)}>Edit</button>
            <button className="danger" disabled={busy} onClick={() =>
              confirm('Cancel this sail? Everyone on it will get an email.') && act(() => rpc('cancel_sail', { p_sail: s.id }))}>
              Cancel sail
            </button>
          </div>
        )}
      </section>

      {notice && <div className="notice row between"><span>{notice}</span><button className="link" onClick={() => setNotice(null)}>Dismiss</button></div>}

      {!cancelled && !past && (
        <section className="card my-status">
          {captaining ? (
            <>
              <p><strong>You’re captaining this one.</strong></p>
              <button className="secondary" disabled={busy} onClick={() =>
                confirm('Take yourself off as a captain? Your seat goes to the waitlist.') &&
                act(() => rpc('set_captain_aboard', { p_sail: s.id, p_captain: me, p_aboard: false }))}>
                I can’t make it
              </button>
            </>
          ) : mine?.status === 'confirmed' ? (
            <>
              <p><strong>You’re on the boat.</strong> 🎉
                {mine.confirmed_at && <span className="muted small"> Seat confirmed {fmtDay(mine.confirmed_at)}.</span>}</p>
              <button className="secondary" disabled={busy} onClick={() =>
                confirm(myGuests.length
                  ? `Give up your seat? Your ${myGuests.length === 1 ? 'guest' : `${myGuests.length} guests`} will be removed too, and the seats go to the waitlist.`
                  : 'Give up your seat? It goes to the next person on the waitlist.') &&
                act(() => rpc('leave_sail', { p_sail: s.id }))}>Can’t make it</button>
            </>
          ) : mine?.status === 'waitlist' ? (
            <>
              <p><strong>You’re #{waitPos(mine.id)} on the waitlist.</strong> We’ll email you if a seat opens.</p>
              <button className="secondary" disabled={busy} onClick={() => act(() => rpc('leave_sail', { p_sail: s.id }))}>Leave waitlist</button>
            </>
          ) : !joining ? (
            <>
              <p>{open > 0 ? `${open} seat${open === 1 ? '' : 's'} open.` : `Full right now · ${waitlist.length} on the waitlist.`}</p>
              <button className="primary" disabled={busy} onClick={() => (s.guest_limit > 0 ? setJoining(true) : join())}>
                {open > 0 && waitlist.length === 0 ? 'Count me in' : 'Join the waitlist'}
              </button>
            </>
          ) : (
            <form className="stack-s" onSubmit={(e) => { e.preventDefault(); join(); }}>
              <p className="m0"><strong>Bringing anyone?</strong> <span className="muted small">Up to {s.guest_limit}. Guests take passenger seats; if your group doesn’t fit, the rest wait.</span></p>
              {drafts.map((d, i) => (
                <div key={i} className="guest-draft">
                  <label>Guest {i + 1} name<input required value={d.name} onChange={(e) => setDrafts(drafts.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} /></label>
                  <label>Notes for the captains (optional)<input value={d.notes} maxLength={300} placeholder="e.g. vegetarian, first time sailing" onChange={(e) => setDrafts(drafts.map((x, j) => (j === i ? { ...x, notes: e.target.value } : x)))} /></label>
                  <button type="button" className="small-btn link" onClick={() => setDrafts(drafts.filter((_, j) => j !== i))}>Remove guest</button>
                </div>
              ))}
              {drafts.length < s.guest_limit && (
                <button type="button" className="small-btn" onClick={() => setDrafts([...drafts, { name: '', notes: '' }])}>+ Add a guest</button>
              )}
              <div className="row gap-s wrap">
                <button className="primary" disabled={busy}>
                  {drafts.length ? `Sign up me + ${drafts.length} guest${drafts.length === 1 ? '' : 's'}` : 'Just me'}
                </button>
                <button type="button" className="link" onClick={() => { setJoining(false); setDrafts([]); }}>Cancel</button>
              </div>
            </form>
          )}
        </section>
      )}

      {mine && !cancelled && !past && (myGuests.length > 0 || s.guest_limit > 0) && (
        <Section title={`Your guests (${myGuests.length} of ${s.guest_limit})`}>
          <ul className="list">
            {myGuests.map((g) => (
              <li key={g.id}>
                {editingGuest === g.id ? (
                  <form className="stack-s" onSubmit={(e) => {
                    e.preventDefault();
                    act(() => rpc('update_guest', { p_signup: g.id, p_name: guestDraft.name, p_notes: guestDraft.notes })).then(() => setEditingGuest(null));
                  }}>
                    <label>Name<input required value={guestDraft.name} onChange={(e) => setGuestDraft({ ...guestDraft, name: e.target.value })} /></label>
                    <label>Notes for the captains<input value={guestDraft.notes} maxLength={300} onChange={(e) => setGuestDraft({ ...guestDraft, notes: e.target.value })} /></label>
                    <div className="row gap-s"><button className="small-btn primary" disabled={busy}>Save</button>
                      <button type="button" className="small-btn link" onClick={() => setEditingGuest(null)}>Cancel</button></div>
                  </form>
                ) : (
                  <div className="row between">
                    <span>{g.guest_name}
                      <span className="muted small"> · {g.status === 'confirmed' ? 'on the boat' : `#${waitPos(g.id)} on the waitlist`}</span>
                      {data.guestNotes.get(g.id) && <span className="muted small"> · {data.guestNotes.get(g.id)}</span>}
                    </span>
                    <span className="row gap-s">
                      <button className="small-btn link" disabled={busy} onClick={() => { setEditingGuest(g.id); setGuestDraft({ name: g.guest_name ?? '', notes: data.guestNotes.get(g.id) ?? '' }); }}>Edit</button>
                      <button className="small-btn link" disabled={busy} onClick={() => confirm(`Remove ${g.guest_name}?`) && act(() => rpc('remove_guest', { p_signup: g.id }))}>Remove</button>
                    </span>
                  </div>
                )}
              </li>
            ))}
            {myGuests.length === 0 && <li className="muted small">You haven’t added anyone.</li>}
          </ul>
          {myGuests.length < s.guest_limit && (
            <AddGuest busy={busy} onAdd={(n, notes) => act(() => rpc('add_guest', { p_sail: s.id, p_name: n, p_notes: notes || null }))} />
          )}
        </Section>
      )}

      {!cancelled && <Section title="Weather"><WeatherPanel startsAt={s.starts_at} f={data.forecast} /></Section>}

      {!cancelled && !past && (
        <Section title="Plan your day">
          <PlanYourDay sail={s} forecast={data.forecast} eventDescription={data.eventDescription} />
        </Section>
      )}

      <Section title="What to bring">
        {s.bring_note && <p className="pre note">{s.bring_note}</p>}
        {data.items.length === 0 && !s.bring_note && <p className="muted small">Nothing listed yet.</p>}
        <div className="chips">
          {data.items.map((it) => {
            const mineItem = it.claimed_by === me;
            const canToggle = !cancelled && (mineItem || (!it.claimed_by && onRoster) || (isCaptain && Boolean(it.claimed_by)));
            const canRemove = !cancelled && (isCaptain || it.created_by === me);
            return (
              <span key={it.id} className={`chip ${mineItem ? 'mine' : it.claimed_by ? 'claimed' : ''}`}>
                <button type="button" className="chip-label" disabled={busy || !canToggle}
                  title={it.claimed_by ? (mineItem ? 'Tap to unclaim' : `${name(it.claimed_by)} is bringing this`) : 'Tap to say you’ll bring it'}
                  onClick={() => act(() => rpc('claim_bring_item', { p_item: it.id, p_claim: !it.claimed_by }))}>
                  {it.claimed_by ? '✓ ' : '+ '}{it.label}
                  {it.claimed_by && <span className="who"> · {mineItem ? 'you' : name(it.claimed_by)}</span>}
                </button>
                {canRemove && <button type="button" aria-label={`Remove ${it.label}`} disabled={busy}
                  onClick={() => (!it.claimed_by || confirm(`${name(it.claimed_by)} said they’d bring this. Remove it?`)) &&
                    act(() => rpc('delete_bring_item', { p_item: it.id }))}>×</button>}
              </span>
            );
          })}
        </div>
        {onRoster && !cancelled && data.items.some((i) => !i.claimed_by) && (
          <p className="muted small">Tap an item to say you’ll bring it.</p>
        )}
        {(onRoster || isCaptain) && !cancelled && (
          <div className="stack-s" style={{ marginTop: '.75rem' }}>
            <ChipInput chips={newItems} onChange={setNewItems}
              placeholder={isCaptain ? 'Add to the list, e.g. Ice' : 'Add something you’ll bring…'} />
            {newItems.length > 0 && (
              <button className="secondary" disabled={busy} onClick={() => act(async () => {
                // Passengers add things they're bringing; captains add things that are needed.
                for (const label of newItems) await rpc('add_bring_item', { p_sail: s.id, p_label: label, p_claim: !isCaptain });
                setNewItems([]);
              })}>Add {newItems.length === 1 ? 'item' : `${newItems.length} items`}</button>
            )}
          </div>
        )}
      </Section>

      <Section title={`Who’s going (${s.captain_count + confirmed.length}${isCaptain && s.held_seats ? ` + ${s.held_seats} held` : ''} of 12)`}>
        {headsUp && <p className="heads-up">Heads up: {headsUp}</p>}
        <h4>Captains</h4>
        <ul className="list">
          {data.crew.map((id) => (
            <li key={id} className="row between">
              <span>{name(id)}{id === me && ' (you)'}</span>
              {isCaptain && !cancelled && <button className="small-btn link" disabled={busy}
                onClick={() => confirm(`Remove ${name(id)} as a captain on this trip?`) &&
                  act(() => rpc('set_captain_aboard', { p_sail: s.id, p_captain: id, p_aboard: false }))}>Remove</button>}
            </li>
          ))}
        </ul>
        {isCaptain && !cancelled && captainsNotAboard.length > 0 && (
          <div className="row gap-s">
            <select value={addCaptain} onChange={(e) => setAddCaptain(e.target.value)}>
              <option value="">Add a captain…</option>
              {captainsNotAboard.map((m) => <option key={m.id} value={m.id}>{displayName(m)}</option>)}
            </select>
            <button className="small-btn" disabled={!addCaptain || busy}
              onClick={() => act(() => rpc('set_captain_aboard', { p_sail: s.id, p_captain: addCaptain, p_aboard: true })).then(() => setAddCaptain(''))}>Add</button>
          </div>
        )}

        <h4>Passengers ({confirmed.length} of {s.passenger_capacity})</h4>
        <ul className="list">
          {confirmed.map((g) => (
            <li key={g.id} className="row between">
              <span>
                {who(g)}{g.user_id === me && ' (you)'}
                {g.guest_name && <span className="muted small"> · guest of {g.host_user_id === me ? 'you' : name(g.host_user_id)}</span>}
                {!g.guest_name && g.added_by && g.added_by !== g.user_id && <span className="muted small"> · invited</span>}
                {isCaptain && g.confirmed_at && <span className="muted small"> · since {fmtDay(g.confirmed_at)}</span>}
                {tags(g)}
              </span>
              {isCaptain && !cancelled && (
                <span className="row gap-s">
                  <button className="small-btn link" disabled={busy} onClick={() => act(() => rpc('move_to_waitlist', { p_signup: g.id }))}>Move to waitlist</button>
                  <button className="small-btn link" disabled={busy}
                    onClick={() => confirm(g.guest_name ? `Remove ${who(g)}?` : `Remove ${who(g)} from this sail? Any guests they brought are removed too.`) &&
                      act(() => rpc(g.guest_name ? 'remove_guest' : 'remove_signup', { p_signup: g.id }))}>Remove</button>
                </span>
              )}
            </li>
          ))}
          {confirmed.length === 0 && <li className="muted small">No passengers yet.</li>}
        </ul>

        {isCaptain && (
          <>
            <h4>Held seats ({s.held_seats})</h4>
            <p className="muted small">Saved for captains to invite someone. Only captains see these. Releasing a hold gives it to the waitlist.</p>
            {!cancelled && (
              <div className="stack-s">
                <div className="row gap-s wrap">
                  <button className="small-btn" disabled={busy} onClick={() => act(() => rpc('add_hold', { p_sail: s.id }))}>+ Hold a seat</button>
                  <button className="small-btn" disabled={busy || s.held_seats === 0} onClick={() => act(() => rpc('release_hold', { p_sail: s.id }))}>Release a hold</button>
                </div>
                {s.held_seats > 0 && (
                  <div className="row gap-s">
                    <select value={fillWith} onChange={(e) => setFillWith(e.target.value)}>
                      <option value="">Give a held seat to…</option>
                      {fillCandidates.map((m) => <option key={m.id} value={m.id}>{displayName(m)}</option>)}
                    </select>
                    <button className="small-btn" disabled={!fillWith || busy}
                      onClick={() => act(() => rpc('fill_hold', { p_sail: s.id, p_user: fillWith })).then(() => setFillWith(''))}>Add</button>
                  </div>
                )}
              </div>
            )}
          </>
        )}

        <h4>Waitlist ({waitlist.length})</h4>
        <ol className="list">
          {waitlist.map((g) => (
            <li key={g.id} className="row between">
              <span>{who(g)}{g.user_id === me && ' (you)'}
                {g.guest_name && <span className="muted small"> · guest of {g.host_user_id === me ? 'you' : name(g.host_user_id)}</span>}
                {tags(g)}</span>
              {isCaptain && !cancelled && (
                <span className="row gap-s">
                  <button className="small-btn link" disabled={busy} onClick={() => act(() => rpc('move_to_boat', { p_signup: g.id }))}>Move to boat</button>
                  <button className="small-btn link" disabled={busy}
                    onClick={() => act(() => rpc(g.guest_name ? 'remove_guest' : 'remove_signup', { p_signup: g.id }))}>Remove</button>
                </span>
              )}
            </li>
          ))}
          {waitlist.length === 0 && <li className="muted small">Nobody waiting.</li>}
        </ol>
      </Section>

      {data.music && !cancelled && <MusicAboard music={data.music} />}

      <Section title="Messages">
        {data.msgs.length === 0 && <p className="muted small">No messages yet.</p>}
        <ul className="messages">
          {data.msgs.map((m) => (
            <li key={m.id}>
              <MessageItem m={m} authorName={name(m.author_id)} busy={busy}
                canEdit={m.author_id === me} canDelete={m.author_id === me || isCaptain}
                onEdit={(body) => act(() => rpc('edit_message', { p_id: m.id, p_body: body }))}
                onDelete={() => act(() => rpc('delete_message', { p_id: m.id }))} />
            </li>
          ))}
        </ul>
        {(onRoster || isCaptain) ? (
          <form className="stack-s" onSubmit={(e) => {
            e.preventDefault();
            if (!message.trim()) return;
            act(() => rpc('post_message', { p_sail: s.id, p_body: message })).then(() => setMessage(''));
          }}>
            <textarea rows={2} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Message everyone on this sail (sent by email)" />
            <button className="secondary" disabled={busy || !message.trim()}>Send</button>
          </form>
        ) : <p className="muted small">Sign up to message the people on this sail.</p>}
      </Section>
    </div>
  );
}

function AddGuest({ busy, onAdd }: { busy: boolean; onAdd: (name: string, notes: string) => void }) {
  const [n, setN] = useState('');
  const [notes, setNotes] = useState('');
  return (
    <form className="stack-s" onSubmit={(e) => { e.preventDefault(); if (n.trim()) { onAdd(n.trim(), notes.trim()); setN(''); setNotes(''); } }}>
      <input value={n} onChange={(e) => setN(e.target.value)} placeholder="Guest’s name" aria-label="Guest’s name" />
      <input value={notes} maxLength={300} onChange={(e) => setNotes(e.target.value)} placeholder="Notes for the captains (optional)" aria-label="Notes for the captains" />
      <button className="secondary" disabled={busy || !n.trim()}>Add guest</button>
    </form>
  );
}

const SERVICE_NAMES: Record<string, string> = { tidal: 'Tidal', spotify: 'Spotify', apple_music: 'Apple Music', other: 'Other' };

function MusicAboard({ music }: { music: SailMusic }) {
  const top = (list: MusicCount[], n: number) => list.slice(0, n).map((x) => (x.count > 1 ? `${x.name} (${x.count})` : x.name));
  const services = Object.entries(music.services).map(([k, v]) => `${SERVICE_NAMES[k] ?? k} ${v}`).join(' · ');
  return (
    <Section title="Music aboard">
      {music.shared === 0 ? (
        <p className="muted small">Nobody aboard has added favourite music yet. <a href="#/profile">Add yours</a> to shape the playlist.</p>
      ) : (
        <div className="stack-s">
          <p className="muted small m0">From {music.shared} of {music.aboard} people aboard. <a href="#/profile">Edit yours</a></p>
          {music.genres.length > 0 && <div className="chips">{top(music.genres, 8).map((g) => <span key={g} className="chip">{g}</span>)}</div>}
          {music.artists.length > 0 && <p className="small m0"><strong>Artists:</strong> {top(music.artists, 10).join(', ')}</p>}
          {music.songs.length > 0 && <p className="small m0"><strong>Songs:</strong> {top(music.songs, 6).join(', ')}</p>}
          {services && <p className="muted small m0">Listens on: {services}</p>}
        </div>
      )}
    </Section>
  );
}
