import { useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import { navigate } from '../lib/router';
import { displayName, fmtDay, fmtRange, fmtStamp, signupsClosed, signupNotOpen } from '../lib/format';
import type {
  Announcement, BringItem, EventType, Forecast, GuestDetail, Member, MemberTier, MusicCount, PreferenceOption, ProfilePreference, Sail, SailMusic, Signup,
} from '../lib/types';
import { ChipInput, ErrorNote, MessageItem, Section, useLoader, WeatherPanel } from '../components';
import { SailDaySections } from '../plan';
import type { FaqQuestion } from '../lib/faq';
import { Button, FormField } from '../ui/controls';
import { Avatar, StatusBadge } from '../ui/seating';
import CaptainSailManagement, { type SetupAnswers } from './CaptainSailManagement';
import '../styles/passenger.css';
import '../styles/captain.css';

interface GuestDraft { name: string; notes: string }

export default function SailDetail({ sailId }: { sailId: string }) {
  const { profile, isCaptain } = useSession();
  const me = profile!.id;
  const [newItems, setNewItems] = useState<string[]>([]);
  const [bringDraft, setBringDraft] = useState('');
  const [bringError, setBringError] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [joining, setJoining] = useState(false);
  const [drafts, setDrafts] = useState<GuestDraft[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [editingGuest, setEditingGuest] = useState<string | null>(null);
  const [guestDraft, setGuestDraft] = useState<GuestDraft>({ name: '', notes: '' });

  const { data, error, setError, busy, act } = useLoader(async () => {
    const [sail, crew, signups, members, items, msgs, fc, opts, prefs, notes, events, music, faq, tiers, answers, opensAt, windows] = await Promise.all([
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
      supabase.from('event_types').select('id, name, description, details, image_path, image_alt_text'),
      supabase.rpc('sail_music', { p_sail: sailId }),                      // errors for people not on the sail
      supabase.from('faq_questions').select('section, anchor, answer')
        .in('section', ['dock', 'wear']).in('anchor', ['meeting-spot', 'arrival', 'shoes', 'layers', 'sun']),
      supabase.from('member_tiers').select('user_id, tier'),               // #64: empty unless you're a captain
      supabase.from('profiles').select('id, sailing_experience, seasickness, dietary_note'),   // #63: captains see all; others only their own
      supabase.rpc('my_signup_opens_at', { p_sail: sailId }),              // #75: a time only, never the tier
      supabase.from('sail_windows').select('tier2_at, tier3_at').eq('sail_id', sailId).maybeSingle(),   // #75: captains only
    ]);
    if (sail.error) throw sail.error;
    if (faq.error || events.error) throw faq.error ?? events.error;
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
      answers: new Map(((answers.data ?? []) as SetupAnswers[]).map((a) => [a.id, a])),
      guestNotes: new Map(((notes.data ?? []) as GuestDetail[]).map((g) => [g.signup_id, g.notes])),
      music: music.error ? null : (music.data as SailMusic),
      event: ((events.data ?? []) as EventType[]).find((event) => event.name === s?.event_tag),
      faq: (faq.data ?? []) as Pick<FaqQuestion, 'section' | 'anchor' | 'answer'>[],
      tiers: new Map(((tiers.data ?? []) as MemberTier[]).map((t) => [t.user_id, t.tier])),
      opensAt: opensAt.error ? null : (opensAt.data as string | null),
      windows: windows.data as { tier2_at: string; tier3_at: string } | null,
    };
  }, [sailId]);

  if (!data) return <div className="stack"><ErrorNote error={error} onClose={() => setError(null)} /><p className="muted">Loading…</p></div>;
  if (!data.sail) return <div className="card">This sail doesn’t exist anymore. <a href="#/">Back to sails</a></div>;

  const s = data.sail;
  const name = (id: string | null) => (id ? displayName(data.members.get(id)) : 'Former member');
  const who = (g: Signup) => g.guest_name ?? name(g.user_id);
  const confirmed = data.signups.filter((g) => g.status === 'confirmed');
  const waitlist = data.signups.filter((g) => g.status === 'waitlist');
  const mine = data.signups.find((g) => g.user_id === me);
  const myGuests = data.signups.filter((g) => g.host_user_id === me);
  const captaining = data.crew.includes(me);
  const onRoster = captaining || Boolean(mine);
  const cancelled = s.status === 'cancelled';
  const past = new Date(s.ends_at) < new Date();
  const locked = !isCaptain && signupsClosed(s.locks_at);   // #60
  const notOpenYet = !isCaptain && signupNotOpen(data.opensAt);   // #75
  const heldBack = data.windows ? signupNotOpen(data.windows.tier3_at) : false;   // #75: captains: some tier still waiting
  const open = Math.max(0, s.passenger_capacity - s.confirmed_count);
  const availableToJoin = waitlist.length ? 0 : open;
  const groupSize = drafts.length + 1;
  const groupSeated = Math.min(groupSize, availableToJoin);
  const groupWaiting = groupSize - groupSeated;
  const waitPos = (id: string) => waitlist.findIndex((g) => g.id === id) + 1;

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

  const captainHeader = (
    <header className="captain-sail-heading">
      <div>
        <div className="row wrap gap-s">
          {s.event_tag && <p className="m0"><strong>{s.event_tag}</strong>{data.event?.description && `: ${data.event?.description}`}</p>}
          <span className="captain-view-label">Captain view</span>
          {cancelled && <StatusBadge tone="warn">Cancelled</StatusBadge>}
        </div>
        <h1>{s.title}</h1>
        <p className="muted">{fmtRange(s.starts_at, s.ends_at)}
          {s.guest_limit > 0 && ` · up to ${s.guest_limit} guest${s.guest_limit === 1 ? '' : 's'} each`}
        </p>
        {s.details && <p className="pre">{s.details}</p>}
      </div>
      {!cancelled && (
        <div className="captain-actions">
          <Button variant="secondary" onClick={() => navigate(`/sail/${s.id}/edit`)}>Edit sail</Button>
          <Button variant="destructive" disabled={busy} onClick={() =>
            confirm('Cancel this sail? Everyone on it will get an email.') && void act(() => rpc('cancel_sail', { p_sail: s.id }))}>
            Cancel sail
          </Button>
        </div>
      )}
    </header>
  );

  const header = (
      <section className="card passenger-sail-header">
        <div className="row wrap gap-s">
          <h1 className="m0">{s.title}</h1>
          {cancelled && <StatusBadge tone="warn">Cancelled</StatusBadge>}
        </div>
        <p className="muted"><time dateTime={s.starts_at}>{fmtRange(s.starts_at, s.ends_at)}</time></p>
        {s.location && <p className="muted m0">{s.location}</p>}
        {s.event_tag && <p className="sailing-event m0">
          <strong>{s.event_tag}{data.event?.description ? ':' : ''}</strong>{data.event?.description && ` ${data.event?.description}`}
        </p>}
        {s.details && <p className="pre">{s.details}</p>}
        <p className="small muted">
          {s.captain_count} captains · {s.passenger_capacity} passenger seats
          · 12 max aboard
          {s.guest_limit > 0 && ` · up to ${s.guest_limit} guest${s.guest_limit === 1 ? '' : 's'} each`}
        </p>
      </section>
  );

  const seatStatus = !cancelled && !past && (!isCaptain || !captaining) && (
        <section className={`card my-status${!isCaptain && mine ? ` passenger-seat-${mine.status}` : ''}`}>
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
              <div>
                <h2>You’re on the boat.</h2>
                {mine.confirmed_at && <p className="m0 small">Seat confirmed {fmtDay(mine.confirmed_at)}.</p>}
              </div>
              <Button variant="secondary" disabled={busy} onClick={() =>
                confirm(myGuests.length
                  ? `Give up your seat? Your ${myGuests.length === 1 ? 'guest' : `${myGuests.length} guests`} will be removed too, and the seats go to the waitlist.`
                  : 'Give up your seat? It goes to the next person on the waitlist.') &&
                act(() => rpc('leave_sail', { p_sail: s.id }))}>Can’t make it</Button>
            </>
          ) : mine?.status === 'waitlist' ? (
            <>
              <div>
                <h2>You’re #{waitPos(mine.id)} on the waitlist.</h2>
                <p className="m0 small">We’ll email you if a seat opens.</p>
              </div>
              <Button variant="secondary" disabled={busy} onClick={() => act(() => rpc('leave_sail', { p_sail: s.id }))}>Leave waitlist</Button>
            </>
          ) : notOpenYet ? (
            <div>
              <h2>Opens for you on {fmtStamp(data.opensAt!)}</h2>
              <p className="m0 small">You can’t sign up before then. We’ll email you when it opens.</p>
            </div>
          ) : locked ? (
            <div>
              <h2>Sign-ups are closed.</h2>
              <p className="m0 small">Sign-ups closed {fmtStamp(s.locks_at)}. Ask a captain if you’d like to come along.</p>
            </div>
          ) : !joining ? (
            <>
              <h2>{open > 0 ? `${open} seat${open === 1 ? '' : 's'} open` : `Full · ${waitlist.length} on the waitlist`}</h2>
              <Button busy={busy} onClick={() => (s.guest_limit > 0 ? setJoining(true) : join())}>
                {availableToJoin > 0 ? 'Count me in' : 'Join the waitlist'}
              </Button>
            </>
          ) : (
            <form className="passenger-join stack-s" onSubmit={(e) => { e.preventDefault(); join(); }}>
              <div>
                <h2>{availableToJoin > 0 ? 'Count me in' : 'Join the waitlist'}</h2>
                <p className="muted small m0">{fmtRange(s.starts_at, s.ends_at)}</p>
              </div>
              <div className="passenger-join-guests stack-s">
                <div className="row between wrap">
                  <div>
                    <strong>Bringing guests?</strong>
                    <p className="muted small m0">Up to {s.guest_limit} on this sail.</p>
                  </div>
                  <div className="row gap-s" role="group" aria-label="Number of guests">
                    <Button variant="secondary" aria-label="Remove last guest" disabled={busy || !drafts.length}
                      onClick={() => setDrafts(drafts.slice(0, -1))}>−</Button>
                    <output aria-live="polite">{drafts.length}</output>
                    <Button variant="secondary" aria-label="Add a guest" disabled={busy || drafts.length >= s.guest_limit}
                      onClick={() => setDrafts([...drafts, { name: '', notes: '' }])}>+</Button>
                  </div>
                </div>
                {drafts.map((d, i) => (
                  <div key={i} className="passenger-join-draft stack-s">
                    <FormField label={`Guest ${i + 1} name`}>
                      {(field) => <input {...field} required value={d.name}
                        onChange={(e) => setDrafts(drafts.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} />}
                    </FormField>
                    <FormField label="Notes for the captains (optional)">
                      {(field) => <input {...field} value={d.notes} maxLength={300} placeholder="e.g. vegetarian, first time sailing"
                        onChange={(e) => setDrafts(drafts.map((x, j) => j === i ? { ...x, notes: e.target.value } : x))} />}
                    </FormField>
                    <Button variant="ghost" className="passenger-subtle-action" disabled={busy}
                      onClick={() => setDrafts(drafts.filter((_, j) => i !== j))}>Remove guest {i + 1}</Button>
                  </div>
                ))}
              </div>
              <div className="passenger-join-preview stack-s">
                <strong>Your group</strong>
                <div className="row wrap gap-s" aria-live="polite">
                  {groupSeated > 0 && <StatusBadge tone="good">{groupSeated} aboard</StatusBadge>}
                  {groupWaiting > 0 && <StatusBadge tone="calm">{groupWaiting} on the waitlist</StatusBadge>}
                </div>
                <p className="small muted m0">Based on current availability. You’ll see the result after you sign up.</p>
              </div>
              <Button type="submit" busy={busy}>
                {drafts.length ? `Sign up me + ${drafts.length} guest${drafts.length === 1 ? '' : 's'}` : 'Just me'}
              </Button>
              <Button variant="ghost" className="passenger-subtle-action" disabled={busy}
                onClick={() => { setJoining(false); setDrafts([]); }}>Cancel</Button>
            </form>
          )}
        </section>
      );

  // #27: captains aboard bring guests too.
  const guests = (mine || captaining) && !cancelled && !past && (myGuests.length > 0 || s.guest_limit > 0) && (
        <Section title="Your guests" right={<span className="small muted">{myGuests.length} of {s.guest_limit}</span>}>
          {captaining && myGuests.length < s.guest_limit && (
            <p className="muted small m0">
              {s.held_seats > 0
                ? `Your guests take a held seat first (${s.held_seats} left), then an open seat.`
                : 'No held seats left, so your guests take an open seat or join the waitlist.'}
            </p>
          )}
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
                  <div className="row between wrap">
                    <div className="row gap-s">
                      <Avatar variant="guest" name={who(g)} />
                      <div className="passenger-roster-name">
                        <strong>{g.guest_name}</strong>
                        <span className="muted small">{g.status === 'confirmed' ? 'On the boat' : `#${waitPos(g.id)} on the waitlist`}</span>
                        {data.guestNotes.get(g.id) && <span className="muted small">{data.guestNotes.get(g.id)}</span>}
                      </div>
                    </div>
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
          {locked && <p className="muted small m0">Sign-ups are closed. Ask a captain to add a guest.</p>}
          {!locked && myGuests.length < s.guest_limit && (
            <AddGuest busy={busy} onAdd={(n, notes) => act(() => rpc('add_guest', { p_sail: s.id, p_name: n, p_notes: notes || null }))} />
          )}
        </Section>
      );

  const weather = !cancelled && <Section title={isCaptain ? 'Weather' : 'On the water'}><WeatherPanel startsAt={s.starts_at} f={data.forecast} /></Section>;

  const plan = !cancelled && !past && (
    <SailDaySections sail={s} forecast={data.forecast} event={data.event} faq={data.faq} />
  );

  const changeBringList = (action: () => Promise<unknown>) => {
    setBringError(null);
    return act(async () => {
      try { await action(); }
      catch (error) { setBringError((error as Error).message); }
    });
  };

  const bringList = (isCaptain && !cancelled || Boolean(s.bring_note?.trim()) || data.items.length > 0) && (
      <Section title="What to bring" right={isCaptain && data.items.length > 0 && (
          <span className="small muted">{data.items.filter((item) => item.claimed_by).length} of {data.items.length} claimed</span>
        )}>
        {s.bring_note && <p className="pre note">{s.bring_note}</p>}
        <div className="chips">
          {data.items.map((it) => {
            const mineItem = it.claimed_by === me;
            const canToggle = !cancelled && (mineItem || (!it.claimed_by && onRoster) || (isCaptain && Boolean(it.claimed_by)));
            const canRemove = !cancelled && (isCaptain || it.created_by === me);
            return (
              <span key={it.id} className="row gap-s">
                <button type="button" className={`chip bring-choice ${mineItem ? 'mine' : it.claimed_by ? 'claimed' : ''}`}
                  disabled={busy || !canToggle} aria-pressed={Boolean(it.claimed_by)}
                  aria-label={it.claimed_by ? `Unclaim ${it.label}` : `Claim ${it.label}`}
                  onClick={() => changeBringList(() => rpc('claim_bring_item', { p_item: it.id, p_claim: !it.claimed_by }))}>
                  {it.claimed_by ? '✓ ' : '+ '}{it.label}
                  {it.claimed_by && <span className="who"> · {mineItem ? 'you' : name(it.claimed_by)}</span>}
                </button>
                {canRemove && <button type="button" aria-label={`Remove ${it.label}`} disabled={busy}
                  onClick={() => (!it.claimed_by || confirm(`${name(it.claimed_by)} said they’d bring this. Remove it?`)) &&
                    changeBringList(() => rpc('delete_bring_item', { p_item: it.id }))}>×</button>}
              </span>
            );
          })}
        </div>
        {onRoster && !cancelled && data.items.some((i) => !i.claimed_by) && (
          <p className="muted small">Tap an item to say you’ll bring it.</p>
        )}
        {!onRoster && !isCaptain && !cancelled && data.items.some((item) => !item.claimed_by) && (
          <p className="muted small">Join this sail to offer to bring an item.</p>
        )}
        <ErrorNote error={bringError} onClose={() => setBringError(null)} />
        {onRoster && !isCaptain && !cancelled && (
          <form className="stack-s passenger-bring-input" onSubmit={(event) => {
            event.preventDefault();
            const label = bringDraft.trim();
            if (label) void changeBringList(async () => {
              await rpc('add_bring_item', { p_sail: s.id, p_label: label, p_claim: true });
              setBringDraft('');
            });
          }}>
            <FormField label="Something else you’ll bring">
              {(field) => <input {...field} value={bringDraft} maxLength={200}
                onChange={(event) => setBringDraft(event.target.value)} />}
            </FormField>
            <Button type="submit" variant="secondary" busy={busy} disabled={!bringDraft.trim()}>Add item</Button>
          </form>
        )}
        {isCaptain && !cancelled && (
          <div className="stack-s passenger-bring-input">
            <ChipInput chips={newItems} onChange={setNewItems}
              placeholder="Add to the list, e.g. Ice" />
            {newItems.length > 0 && (
              <button className="secondary" disabled={busy} onClick={() => changeBringList(async () => {
                for (const label of newItems) await rpc('add_bring_item', { p_sail: s.id, p_label: label, p_claim: false });
                setNewItems([]);
              })}>Add {newItems.length === 1 ? 'item' : `${newItems.length} items`}</button>
            )}
          </div>
        )}
      </Section>
  );

  const musicAboard = data.music && !cancelled && <MusicAboard music={data.music} />;

  const chat = (
      <Section title={isCaptain ? 'Messages' : 'Boat chat'}>
        {data.msgs.length === 0 && <p className="muted small">No messages yet.</p>}
        <ul className="messages">
          {data.msgs.map((m) => (
            <li key={m.id} className={!isCaptain && m.author_id && data.members.get(m.author_id)?.role === 'captain' ? 'passenger-captain-message' : undefined}>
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
            <div className="passenger-chat-compose">
              <textarea rows={2} value={message} onChange={(e) => setMessage(e.target.value)}
                aria-label="Message everyone on this sail" placeholder="Message everyone on this sail (sent by email)" />
              <Button type="submit" disabled={!message.trim()} busy={busy}>Send</Button>
            </div>
          </form>
        ) : <p className="muted small">Sign up to message the people on this sail.</p>}
      </Section>
  );

  return (
    <div className={isCaptain ? 'stack captain-screen' : 'stack passenger-sail'}>
      <a href="#/" className={isCaptain ? 'link captain-back' : 'link small passenger-back'}>← All sails</a>
      <ErrorNote error={error} onClose={() => setError(null)} />
      {notice && <div className="notice row between" role="status"><span>{notice}</span><button className="link" onClick={() => setNotice(null)}>Dismiss</button></div>}
      {isCaptain ? (
        <>
          {captainHeader}
          {seatStatus}
          {guests}
          <CaptainSailManagement sail={s} crew={data.crew} confirmed={confirmed} waitlist={waitlist}
            members={data.members} allMembers={data.allMembers} prefsByUser={data.prefsByUser} answers={data.answers} guestNotes={data.guestNotes} tiers={data.tiers}
            me={me} busy={busy} act={act} windows={heldBack ? data.windows : null}>
            {weather}
            {bringList}
          </CaptainSailManagement>
          {plan}
          {musicAboard}
          {chat}
        </>
      ) : (
        <div className="passenger-sail-layout">
          <div className="passenger-sail-overview stack">
            {header}
            {seatStatus}
          </div>
          {guests && <div className="passenger-sail-guests">{guests}</div>}
          <div className="passenger-sail-chat">{chat}</div>
          {weather && <div className="passenger-sail-weather">{weather}</div>}
          {plan && <div className="passenger-sail-plan">{plan}</div>}
          {bringList && <div className="passenger-sail-bring">{bringList}</div>}
          <div className="passenger-sail-roster">
            <PassengerRoster crew={data.crew} confirmed={confirmed} waitlist={waitlist} me={me} name={name} />
          </div>
          {musicAboard && <div className="passenger-sail-music">{musicAboard}</div>}
        </div>
      )}
    </div>
  );
}

function PassengerRoster({ crew, confirmed, waitlist, me, name }: {
  crew: string[];
  confirmed: Signup[];
  waitlist: Signup[];
  me: string;
  name: (id: string | null) => string;
}) {
  return (
    <div className="passenger-roster">
      <Section title="Who’s going" right={<span className="small muted">{crew.length + confirmed.length} of 12 aboard</span>}>
        <h4>Captains</h4>
        {crew.length ? (
          <ul className="passenger-roster-grid" role="list">
            {crew.map((id) => (
              <li key={id} className="row gap-s">
                <Avatar name={name(id)} variant={id === me ? 'you' : 'captain'} size="small" />
                <span>{name(id)}{id === me && ' (you)'}</span>
              </li>
            ))}
          </ul>
        ) : <p className="small muted m0">No captains aboard yet.</p>}

        <h4>Passengers and guests</h4>
        {confirmed.length ? (
          <ul className="passenger-roster-grid" role="list">
            {confirmed.map((signup) => <PassengerOnRoster key={signup.id} signup={signup} me={me} name={name} />)}
          </ul>
        ) : <p className="small muted m0">No passengers aboard yet.</p>}

        <h4>Waitlist</h4>
        {waitlist.length ? (
          <ol className="passenger-roster-waitlist" role="list">
            {waitlist.map((signup, index) => (
              <PassengerOnRoster key={signup.id} signup={signup} me={me} name={name} position={index + 1} />
            ))}
          </ol>
        ) : <p className="small muted m0">Nobody waiting.</p>}
      </Section>
    </div>
  );
}

function PassengerOnRoster({ signup, me, name, position }: {
  signup: Signup;
  me: string;
  name: (id: string | null) => string;
  position?: number;
}) {
  const display = signup.guest_name ?? name(signup.user_id);
  return (
    <li className="row gap-s">
      {position !== undefined && <span className="small muted">{position}.</span>}
      <Avatar name={display} size="small" variant={signup.user_id === me ? 'you' : signup.guest_name ? 'guest' : 'passenger'} />
      <span className="passenger-roster-name">
        <span>{display}{signup.user_id === me && ' (you)'}</span>
        {signup.guest_name && <span className="small muted">Guest of {signup.host_user_id === me ? 'you' : signup.host_user_id ? name(signup.host_user_id) : 'a former member'}</span>}
        {!signup.guest_name && signup.added_by && signup.added_by !== signup.user_id && <span className="small muted">Invited</span>}
      </span>
    </li>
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
