import { useEffect, useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { navigate } from '../lib/router';
import { toLocalInput } from '../lib/format';
import { EVENT_TAGS, type Member, type Sail } from '../lib/types';

export default function SailForm({ sailId }: { sailId?: string }) {
  const editing = Boolean(sailId);
  const [title, setTitle] = useState('Sail');
  const [start, setStart] = useState('');
  const [hours, setHours] = useState(3);
  const [end, setEnd] = useState('');
  const [tag, setTag] = useState('');
  const [details, setDetails] = useState('');
  const [bringNote, setBringNote] = useState('');
  const [held, setHeld] = useState(1);
  const [sailors, setSailors] = useState<Member[]>([]);
  const [aboard, setAboard] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    supabase.from('member_directory').select('*').eq('role', 'sailor').then(({ data }) => {
      const list = (data ?? []) as Member[];
      setSailors(list);
      if (!editing) setAboard(new Set(list.map((m) => m.id)));
    });
    if (sailId) {
      supabase.from('sails').select('*').eq('id', sailId).single().then(({ data }) => {
        const s = data as Sail | null;
        if (!s) return;
        setTitle(s.title); setStart(toLocalInput(s.starts_at)); setEnd(toLocalInput(s.ends_at));
        setTag(s.event_tag ?? ''); setDetails(s.details ?? ''); setBringNote(s.bring_note ?? '');
      });
    }
  }, [sailId, editing]);

  const endIso = () => (editing ? new Date(end) : new Date(new Date(start).getTime() + hours * 3600_000)).toISOString();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      if (editing) {
        await rpc('update_sail', {
          p_sail: sailId, p_title: title, p_starts_at: new Date(start).toISOString(), p_ends_at: endIso(),
          p_event_tag: tag, p_details: details || null, p_bring_note: bringNote || null,
        });
        navigate(`/sail/${sailId}`);
      } else {
        const id = await rpc<string>('create_sail', {
          p_title: title, p_starts_at: new Date(start).toISOString(), p_ends_at: endIso(),
          p_event_tag: tag || null, p_details: details || null, p_bring_note: bringNote || null,
          p_held_seats: held, p_sailor_ids: [...aboard],
        });
        navigate(`/sail/${id}`);
      }
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  const passengerSeats = 12 - aboard.size - held;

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
          <input list="event-tags" value={tag} onChange={(e) => setTag(e.target.value)} placeholder="None" />
          <datalist id="event-tags">{EVENT_TAGS.map((t) => <option key={t} value={t} />)}</datalist>
        </label>
        <label>Details<textarea rows={3} value={details} onChange={(e) => setDetails(e.target.value)} placeholder="Meeting spot, plan for the day…" /></label>
        <label>What to bring (note)<textarea rows={2} value={bringNote} onChange={(e) => setBringNote(e.target.value)} placeholder="Swimsuits! A bottle of white would be great." /></label>
      </section>

      {!editing && (
        <section className="card stack">
          <h3 className="m0">Seats</h3>
          <div className="checks">
            {sailors.map((m) => (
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
            {aboard.size} sailors + {held} held → <strong>{Math.max(0, passengerSeats)} passenger seats</strong> (12 max aboard)
          </p>
        </section>
      )}
      {editing && <p className="muted small">Change sailors and held seats from the sail page.</p>}

      {error && <p className="error-text">{error}</p>}
      <button className="primary" disabled={busy || passengerSeats < 0 || !start}>
        {editing ? 'Save changes' : 'Post sail (emails everyone)'}
      </button>
    </form>
  );
}
