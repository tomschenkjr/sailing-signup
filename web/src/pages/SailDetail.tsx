import { useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import { navigate } from '../lib/router';
import { displayName, fmtRange } from '../lib/format';
import type { Announcement, BringItem, Forecast, Member, PreferenceOption, ProfilePreference, Sail, Signup } from '../lib/types';
import { ChipInput, ErrorNote, MessageItem, Section, useLoader, WeatherPanel } from '../components';

export default function SailDetail({ sailId }: { sailId: string }) {
  const { profile, isSailor: isCaptain } = useSession();
  const me = profile!.id;
  const [newItems, setNewItems] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [fillWith, setFillWith] = useState('');
  const [addCaptain, setAddCaptain] = useState('');

  const { data, error, setError, busy, act } = useLoader(async () => {
    const [sail, crew, signups, members, items, msgs, fc, opts, prefs] = await Promise.all([
      supabase.from('sail_summary').select('*').eq('id', sailId).maybeSingle(),
      supabase.from('sail_sailors').select('sailor_id').eq('sail_id', sailId),
      supabase.from('signups').select('*').eq('sail_id', sailId).order('position'),
      supabase.from('member_directory').select('*'),
      supabase.from('bring_items').select('*').eq('sail_id', sailId).order('created_at'),
      supabase.from('announcements').select('*').eq('sail_id', sailId).order('created_at'),
      supabase.from('forecasts').select('*').eq('sail_id', sailId).maybeSingle(),
      supabase.from('preference_options').select('id, label').order('label'),
      supabase.from('profile_preferences').select('user_id, option_id'),   // captains see all; others only their own
    ]);
    if (sail.error) throw sail.error;
    const optLabel = new Map(((opts.data ?? []) as PreferenceOption[]).map((o) => [o.id, o.label]));
    const prefsByUser = new Map<string, string[]>();
    for (const p of (prefs.data ?? []) as ProfilePreference[]) {
      const label = optLabel.get(p.option_id);
      if (label) prefsByUser.set(p.user_id, [...(prefsByUser.get(p.user_id) ?? []), label]);
    }
    return {
      sail: sail.data as Sail | null,
      crew: (crew.data ?? []).map((r: { sailor_id: string }) => r.sailor_id),
      signups: (signups.data ?? []) as Signup[],
      members: new Map(((members.data ?? []) as Member[]).map((m) => [m.id, m])),
      allMembers: (members.data ?? []) as Member[],
      items: (items.data ?? []) as BringItem[],
      msgs: (msgs.data ?? []) as Announcement[],
      forecast: fc.data as Forecast | null,
      prefsByUser,
    };
  }, [sailId]);

  if (!data) return <div className="stack"><ErrorNote error={error} onClose={() => setError(null)} /><p className="muted">Loading…</p></div>;
  if (!data.sail) return <div className="card">This sail doesn’t exist anymore. <a href="#/">Back to sails</a></div>;

  const s = data.sail;
  const name = (id: string | null) => displayName(id ? data.members.get(id) : null);
  const confirmed = data.signups.filter((g) => g.status === 'confirmed');
  const waitlist = data.signups.filter((g) => g.status === 'waitlist');
  const mine = data.signups.find((g) => g.user_id === me);
  const captaining = data.crew.includes(me);
  const onRoster = captaining || Boolean(mine);
  const cancelled = s.status === 'cancelled';
  const past = new Date(s.ends_at) < new Date();
  const open = Math.max(0, s.passenger_capacity - s.confirmed_count);
  const captainsNotAboard = data.allMembers.filter((m) => m.role === 'sailor' && !data.crew.includes(m.id));
  const fillCandidates = data.allMembers.filter((m) =>
    !data.crew.includes(m.id) && !confirmed.some((g) => g.user_id === m.id));

  // Preferences: captains see everyone's; passengers only their own (enforced by the database).
  const prefChips = (userId: string) => {
    if (!isCaptain) return null;
    const p = data.prefsByUser.get(userId);
    return p?.length ? <span className="chips inline">{p.map((l) => <span key={l} className="chip pref">{l}</span>)}</span> : null;
  };
  const headsUp = (() => {
    if (!isCaptain) return null;
    const counts = new Map<string, number>();
    for (const g of confirmed) for (const l of data.prefsByUser.get(g.user_id) ?? []) counts.set(l, (counts.get(l) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([l, n]) => `${n} ${l.toLowerCase()}`).join(' · ');
  })();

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
        <p className="muted">{fmtRange(s.starts_at, s.ends_at)}</p>
        {s.details && <p className="pre">{s.details}</p>}
        <p className="small muted">
          {s.sailor_count} captains · {s.passenger_capacity} passenger seats
          {s.held_seats > 0 && ` · ${s.held_seats} held`} · 12 max aboard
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

      {!cancelled && !past && (
        <section className="card my-status">
          {captaining ? (
            <>
              <p><strong>You’re captaining this one.</strong></p>
              <button className="secondary" disabled={busy} onClick={() =>
                confirm('Take yourself off as a captain? Your seat goes to the waitlist.') &&
                act(() => rpc('set_sailor_aboard', { p_sail: s.id, p_sailor: me, p_aboard: false }))}>
                I can’t make it
              </button>
            </>
          ) : mine?.status === 'confirmed' ? (
            <>
              <p><strong>You’re on the boat.</strong> 🎉</p>
              <button className="secondary" disabled={busy} onClick={() =>
                confirm('Give up your seat? It goes to the next person on the waitlist.') &&
                act(() => rpc('leave_sail', { p_sail: s.id }))}>Can’t make it</button>
            </>
          ) : mine?.status === 'waitlist' ? (
            <>
              <p><strong>You’re #{waitlist.findIndex((g) => g.id === mine.id) + 1} on the waitlist.</strong> We’ll email you if a seat opens.</p>
              <button className="secondary" disabled={busy} onClick={() => act(() => rpc('leave_sail', { p_sail: s.id }))}>Leave waitlist</button>
            </>
          ) : (
            <>
              <p>{open > 0 ? `${open} seat${open === 1 ? '' : 's'} open.` : `Full right now · ${waitlist.length} on the waitlist.`}</p>
              <button className="primary" disabled={busy} onClick={() => act(() => rpc('join_sail', { p_sail: s.id }))}>
                {open > 0 && waitlist.length === 0 ? 'Count me in' : 'Join the waitlist'}
              </button>
            </>
          )}
        </section>
      )}

      {!cancelled && <Section title="Weather"><WeatherPanel startsAt={s.starts_at} f={data.forecast} /></Section>}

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

      <Section title={`Who’s going (${s.sailor_count + confirmed.length}${s.held_seats ? ` + ${s.held_seats} held` : ''} of 12)`}>
        {headsUp && <p className="heads-up">Heads up: {headsUp}</p>}
        <h4>Captains</h4>
        <ul className="list">
          {data.crew.map((id) => (
            <li key={id} className="row between">
              <span>{name(id)}{id === me && ' (you)'}</span>
              {isCaptain && !cancelled && <button className="small-btn link" disabled={busy}
                onClick={() => confirm(`Remove ${name(id)} as a captain on this trip?`) &&
                  act(() => rpc('set_sailor_aboard', { p_sail: s.id, p_sailor: id, p_aboard: false }))}>Remove</button>}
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
              onClick={() => act(() => rpc('set_sailor_aboard', { p_sail: s.id, p_sailor: addCaptain, p_aboard: true })).then(() => setAddCaptain(''))}>Add</button>
          </div>
        )}

        <h4>Passengers ({confirmed.length} of {s.passenger_capacity})</h4>
        <ul className="list">
          {confirmed.map((g) => (
            <li key={g.id} className="row between">
              <span>
                {name(g.user_id)}{g.user_id === me && ' (you)'}
                {g.added_by && g.added_by !== g.user_id && <span className="muted small"> · invited</span>}
                {prefChips(g.user_id)}
              </span>
              {isCaptain && !cancelled && (
                <span className="row gap-s">
                  <button className="small-btn link" disabled={busy} onClick={() => act(() => rpc('demote', { p_signup: g.id }))}>Demote</button>
                  <button className="small-btn link" disabled={busy}
                    onClick={() => confirm(`Remove ${name(g.user_id)} from this sail?`) && act(() => rpc('remove_signup', { p_signup: g.id }))}>Remove</button>
                </span>
              )}
            </li>
          ))}
          {confirmed.length === 0 && <li className="muted small">No passengers yet.</li>}
        </ul>

        {(s.held_seats > 0 || isCaptain) && (
          <>
            <h4>Held seats ({s.held_seats})</h4>
            <p className="muted small">Saved for captains to invite someone. Releasing a hold gives it to the waitlist.</p>
            {isCaptain && !cancelled && (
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
              <span>{name(g.user_id)}{g.user_id === me && ' (you)'}{prefChips(g.user_id)}</span>
              {isCaptain && !cancelled && (
                <span className="row gap-s">
                  <button className="small-btn link" disabled={busy} onClick={() => act(() => rpc('promote', { p_signup: g.id }))}>Promote</button>
                  <button className="small-btn link" disabled={busy} onClick={() => act(() => rpc('remove_signup', { p_signup: g.id }))}>Remove</button>
                </span>
              )}
            </li>
          ))}
          {waitlist.length === 0 && <li className="muted small">Nobody waiting.</li>}
        </ol>
      </Section>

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
