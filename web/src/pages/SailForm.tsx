import { useEffect, useState } from 'react';
import { useSession } from '../lib/session';
import { rpc, supabase } from '../lib/supabase';
import { navigate } from '../lib/router';
import { toLocalInput } from '../lib/format';
import type { BringItem, EventType, Member, Sail } from '../lib/types';
import { ChipInput } from '../components';

export default function SailForm({ sailId }: { sailId?: string }) {
  const editing = Boolean(sailId);
  const { profile } = useSession();
  const [title, setTitle] = useState('Sail');
  const [start, setStart] = useState('');
  const [hours, setHours] = useState(3);
  const [end, setEnd] = useState('');
  const [tag, setTag] = useState('');
  const [events, setEvents] = useState<EventType[]>([]);
  const [details, setDetails] = useState('');
  const [bringNote, setBringNote] = useState<string | null>(null);   // legacy free-text note, kept as-is
  const [chips, setChips] = useState<string[]>([]);
  const [existingItems, setExistingItems] = useState<BringItem[]>([]);
  const [held, setHeld] = useState(1);
  const [captains, setCaptains] = useState<Member[]>([]);
  const [aboard, setAboard] = useState<Set<string>>(new Set());
  const [notify, setNotify] = useState(true);
  const [guestLimit, setGuestLimit] = useState(2);
  const [alertCount, setAlertCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    supabase.from('event_types').select('id, name, description').order('name').then(({ data }) => setEvents((data ?? []) as EventType[]));
    if (!editing) {
      supabase.from('settings').select('default_guest_limit').maybeSingle()
        .then(({ data }) => { if (data) setGuestLimit(data.default_guest_limit as number); });
      // #21: who will get the new-sail email (captains can read all profiles)
      supabase.from('profiles').select('id', { count: 'exact', head: true })
        .eq('status', 'approved').eq('notify_new_sails', true).neq('id', profile?.id ?? '')
        .then(({ count }) => setAlertCount(count ?? null));
    }
    supabase.from('member_directory').select('*').eq('role', 'captain').then(({ data }) => {
      const list = (data ?? []) as Member[];
      setCaptains(list);
      if (!editing) setAboard(new Set(list.map((m) => m.id)));
    });
    if (sailId) {
      supabase.from('sails').select('*').eq('id', sailId).single().then(({ data }) => {
        const s = data as Sail | null;
        if (!s) return;
        setTitle(s.title); setStart(toLocalInput(s.starts_at)); setEnd(toLocalInput(s.ends_at));
        setTag(s.event_tag ?? ''); setDetails(s.details ?? ''); setBringNote(s.bring_note); setGuestLimit(s.guest_limit);
      });
      supabase.from('bring_items').select('*').eq('sail_id', sailId).order('created_at').then(({ data }) => {
        const items = (data ?? []) as BringItem[];
        setExistingItems(items);
        setChips(items.map((i) => i.label));
      });
    }
  }, [sailId, editing, profile?.id]);

  const endIso = () => (editing ? new Date(end) : new Date(new Date(start).getTime() + hours * 3600_000)).toISOString();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      if (editing) {
        await rpc('update_sail', {
          p_sail: sailId, p_title: title, p_starts_at: new Date(start).toISOString(), p_ends_at: endIso(),
          p_event_tag: tag, p_details: details || null, p_bring_note: bringNote, p_guest_limit: guestLimit,
        });
        // Sync bring chips: add new ones, remove ones that were taken off.
        const removed = existingItems.filter((i) => !chips.includes(i.label));
        const added = chips.filter((c) => !existingItems.some((i) => i.label === c));
        for (const i of removed) await rpc('delete_bring_item', { p_item: i.id });
        for (const label of added) await rpc('add_bring_item', { p_sail: sailId, p_label: label, p_claim: false });
        navigate(`/sail/${sailId}`);
      } else {
        const id = await rpc<string>('create_sail', {
          p_title: title, p_starts_at: new Date(start).toISOString(), p_ends_at: endIso(),
          p_event_tag: tag || null, p_details: details || null, p_bring_note: null,
          p_held_seats: held, p_captain_ids: [...aboard], p_notify: notify, p_bring_items: chips, p_guest_limit: guestLimit,
        });
        navigate(`/sail/${id}`);
      }
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  const passengerSeats = 12 - aboard.size - held;
  const claimedRemoved = existingItems.filter((i) => i.claimed_by && !chips.includes(i.label));
  const tagIsLegacy = tag && !events.some((ev) => ev.name === tag);

  return (
    <form className="stack" onSubmit={submit}>
      <a href={editing ? `#/sail/${sailId}` : '#/'} className="link small">← Back</a>
      <h2>{editing ? 'Edit sail' : 'New sail'}</h2>
      <section className="card stack">
        <label>Title<input value={title} onChange={(e) => setTitle(e.target.value)} required /></label>
        <label>Starts<input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} required /></label>
        {editing
          ? <label>Ends<input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} required /></label>
          : <label>Length (hours)<input type="number" min={1} max={12} step={0.5} value={hours} onChange={(e) => setHours(Number(e.target.value))} /></label>}
        <label>Special event
          <select value={tag} onChange={(e) => setTag(e.target.value)}>
            <option value="">None</option>
            {tagIsLegacy && <option value={tag}>{tag}</option>}
            {events.map((ev) => <option key={ev.id} value={ev.name}>{ev.name}</option>)}
          </select>
        </label>
        {tag && events.find((ev) => ev.name === tag)?.description && (
          <p className="small event-desc m0">{events.find((ev) => ev.name === tag)?.description}</p>
        )}
        <p className="muted small m0">Captains can change this list in the Captains menu.</p>
        <label>Details<textarea rows={3} value={details} onChange={(e) => setDetails(e.target.value)} placeholder="Meeting spot, plan for the day…" /></label>
        <div className="stack-s">
          <span className="label">What to bring</span>
          <ChipInput chips={chips} onChange={setChips} placeholder="Type an item and press Enter, e.g. Rosé" />
          <p className="muted small m0">Passengers can tap an item to say they’ll bring it.</p>
          {claimedRemoved.length > 0 && (
            <p className="error-text small m0">Removing {claimedRemoved.map((i) => i.label).join(', ')}, which someone already said they’d bring.</p>
          )}
          {bringNote && <p className="muted small m0">Earlier note: “{bringNote}”</p>}
        </div>
      </section>

      {!editing && (
        <section className="card stack">
          <h3 className="m0">Seats</h3>
          <div className="checks">
            {captains.map((m) => (
              <label key={m.id} className="check">
                <input type="checkbox" checked={aboard.has(m.id)} onChange={(e) => {
                  const next = new Set(aboard);
                  if (e.target.checked) next.add(m.id); else next.delete(m.id);
                  setAboard(next);
                }} /> {m.full_name || m.email}
              </label>
            ))}
          </div>
          <label>Held seats<input type="number" min={0} max={12} value={held} onChange={(e) => setHeld(Number(e.target.value))} /></label>
          <p className={passengerSeats < 0 ? 'error-text' : 'muted small'}>
            {aboard.size} captains + {held} held → <strong>{Math.max(0, passengerSeats)} passenger seats</strong> (12 max aboard)
          </p>
        </section>
      )}
      <section className="card stack-s">
        <label>Guests each passenger can bring
          <select value={guestLimit} onChange={(e) => setGuestLimit(Number(e.target.value))}>
            {[0, 1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n === 0 ? 'No guests' : n}</option>)}
          </select>
        </label>
        <p className="muted small m0">Guests take passenger seats. If a party doesn’t fit, the rest go on the waitlist.</p>
      </section>
      {editing && <p className="muted small">Change captains and held seats from the sail page.</p>}

      {!editing && (
        <label className="check card">
          <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
          Email members about this sail{alertCount !== null && ` (${alertCount} ${alertCount === 1 ? 'person gets' : 'people get'} new-sail alerts)`}
        </label>
      )}

      {error && <p className="error-text">{error}</p>}
      <button className="primary" disabled={busy || passengerSeats < 0 || !start}>
        {editing ? 'Save changes' : notify ? `Post sail and email ${alertCount ?? ''} ${alertCount === 1 ? 'person' : 'people'}`.replace('  ', ' ') : 'Post sail quietly'}
      </button>
    </form>
  );
}
