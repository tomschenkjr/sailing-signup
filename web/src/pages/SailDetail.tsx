import { useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import { navigate } from '../lib/router';
import { displayName, fmtRange, fmtStamp } from '../lib/format';
import type { Announcement, BringItem, Forecast, Member, Sail, Signup } from '../lib/types';
import { ErrorNote, Section, useLoader, WeatherPanel } from '../components';

export default function SailDetail({ sailId }: { sailId: string }) {
  const { profile, isSailor } = useSession();
  const me = profile!.id;
  const [newItem, setNewItem] = useState('');
  const [claimNew, setClaimNew] = useState(true);
  const [message, setMessage] = useState('');
  const [fillWith, setFillWith] = useState('');
  const [addSailor, setAddSailor] = useState('');

  const { data, error, setError, busy, act } = useLoader(async () => {
    const [sail, crew, signups, members, items, msgs, fc] = await Promise.all([
      supabase.from('sail_summary').select('*').eq('id', sailId).maybeSingle(),
      supabase.from('sail_sailors').select('sailor_id').eq('sail_id', sailId),
      supabase.from('signups').select('*').eq('sail_id', sailId).order('position'),
      supabase.from('member_directory').select('*'),
      supabase.from('bring_items').select('*').eq('sail_id', sailId).order('created_at'),
      supabase.from('announcements').select('*').eq('sail_id', sailId).order('created_at'),
      supabase.from('forecasts').select('*').eq('sail_id', sailId).maybeSingle(),
    ]);
    if (sail.error) throw sail.error;
    return {
      sail: sail.data as Sail | null,
      crew: (crew.data ?? []).map((r: { sailor_id: string }) => r.sailor_id),
      signups: (signups.data ?? []) as Signup[],
      members: new Map(((members.data ?? []) as Member[]).map((m) => [m.id, m])),
      allMembers: (members.data ?? []) as Member[],
      items: (items.data ?? []) as BringItem[],
      msgs: (msgs.data ?? []) as Announcement[],
      forecast: fc.data as Forecast | null,
    };
  }, [sailId]);

  if (!data) return <div className="stack"><ErrorNote error={error} onClose={() => setError(null)} /><p className="muted">Loading…</p></div>;
  if (!data.sail) return <div className="card">This sail doesn’t exist anymore. <a href="#/">Back to sails</a></div>;

  const s = data.sail;
  const name = (id: string | null) => displayName(id ? data.members.get(id) : null);
  const confirmed = data.signups.filter((g) => g.status === 'confirmed');
  const waitlist = data.signups.filter((g) => g.status === 'waitlist');
  const mine = data.signups.find((g) => g.user_id === me);
  const crewing = data.crew.includes(me);
  const onRoster = crewing || Boolean(mine);
  const cancelled = s.status === 'cancelled';
  const past = new Date(s.ends_at) < new Date();
  const open = Math.max(0, s.passenger_capacity - s.confirmed_count);
  const sailorsNotAboard = data.allMembers.filter((m) => m.role === 'sailor' && !data.crew.includes(m.id));
  const fillCandidates = data.allMembers.filter((m) =>
    !data.crew.includes(m.id) && !confirmed.some((g) => g.user_id === m.id));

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
          {s.sailor_count} sailors · {s.passenger_capacity} passenger seats
          {s.held_seats > 0 && ` · ${s.held_seats} held`} · 12 max aboard
        </p>
        {isSailor && !cancelled && (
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
          {crewing ? (
            <>
              <p><strong>You’re sailing this one.</strong></p>
              <button className="secondary" disabled={busy} onClick={() =>
                confirm('Take yourself off as a sailor? Your seat goes to the waitlist.') &&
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
        <ul className="list">
          {data.items.map((it) => (
            <li key={it.id} className="row between">
              <span>{it.label}{it.claimed_by && <span className="muted small"> · {it.claimed_by === me ? 'you' : name(it.claimed_by)}</span>}</span>
              <span className="row gap-s">
                {onRoster && !it.claimed_by && <button className="small-btn" disabled={busy}
                  onClick={() => act(() => rpc('claim_bring_item', { p_item: it.id, p_claim: true }))}>I’ll bring it</button>}
                {(it.claimed_by === me || (isSailor && it.claimed_by)) && <button className="small-btn link" disabled={busy}
                  onClick={() => act(() => rpc('claim_bring_item', { p_item: it.id, p_claim: false }))}>Unclaim</button>}
                {(isSailor || it.created_by === me) && <button className="small-btn link" disabled={busy}
                  onClick={() => act(() => rpc('delete_bring_item', { p_item: it.id }))} aria-label="Remove">✕</button>}
              </span>
            </li>
          ))}
        </ul>
        {(onRoster || isSailor) && !cancelled && (
          <form className="row gap-s wrap" onSubmit={(e) => {
            e.preventDefault();
            if (!newItem.trim()) return;
            act(() => rpc('add_bring_item', { p_sail: s.id, p_label: newItem, p_claim: claimNew })).then(() => setNewItem(''));
          }}>
            <input className="grow" value={newItem} onChange={(e) => setNewItem(e.target.value)} placeholder="e.g. Rosé, chips, ice" />
            <label className="check"><input type="checkbox" checked={claimNew} onChange={(e) => setClaimNew(e.target.checked)} /> I’ll bring it</label>
            <button className="secondary" disabled={busy}>Add</button>
          </form>
        )}
      </Section>

      <Section title={`Who’s going (${s.sailor_count + confirmed.length}${s.held_seats ? ` + ${s.held_seats} held` : ''} of 12)`}>
        <h4>Sailors</h4>
        <ul className="list">
          {data.crew.map((id) => (
            <li key={id} className="row between">
              <span>{name(id)}{id === me && ' (you)'}</span>
              {isSailor && !cancelled && <button className="small-btn link" disabled={busy}
                onClick={() => confirm(`Remove ${name(id)} as a sailor on this trip?`) &&
                  act(() => rpc('set_sailor_aboard', { p_sail: s.id, p_sailor: id, p_aboard: false }))}>Remove</button>}
            </li>
          ))}
        </ul>
        {isSailor && !cancelled && sailorsNotAboard.length > 0 && (
          <div className="row gap-s">
            <select value={addSailor} onChange={(e) => setAddSailor(e.target.value)}>
              <option value="">Add a sailor…</option>
              {sailorsNotAboard.map((m) => <option key={m.id} value={m.id}>{displayName(m)}</option>)}
            </select>
            <button className="small-btn" disabled={!addSailor || busy}
              onClick={() => act(() => rpc('set_sailor_aboard', { p_sail: s.id, p_sailor: addSailor, p_aboard: true })).then(() => setAddSailor(''))}>Add</button>
          </div>
        )}

        <h4>Passengers ({confirmed.length} of {s.passenger_capacity})</h4>
        <ul className="list">
          {confirmed.map((g) => (
            <li key={g.id} className="row between">
              <span>{name(g.user_id)}{g.user_id === me && ' (you)'}{g.added_by && g.added_by !== g.user_id && <span className="muted small"> · invited</span>}</span>
              {isSailor && !cancelled && (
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

        {(s.held_seats > 0 || isSailor) && (
          <>
            <h4>Held seats ({s.held_seats})</h4>
            <p className="muted small">Saved for sailors to invite someone. Releasing a hold gives it to the waitlist.</p>
            {isSailor && !cancelled && (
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
              <span>{name(g.user_id)}{g.user_id === me && ' (you)'}</span>
              {isSailor && !cancelled && (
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
              <div className="small muted">{name(m.author_id)} · {fmtStamp(m.created_at)}</div>
              <div className="pre">{m.body}</div>
            </li>
          ))}
        </ul>
        {(onRoster || isSailor) ? (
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
