import { useEffect, useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import { navigate } from '../lib/router';
import { displayName, fmtStamp } from '../lib/format';
import type { EventType, PreferenceOption, Profile } from '../lib/types';
import { EditableList, ErrorNote, Section, useLoader } from '../components';

// #15: the captains-only area (formerly "Admin").
export default function Captains() {
  const { profile: me } = useSession();
  const { data, error, setError, busy, act } = useLoader(async () => {
    const [people, events, prefs, settings] = await Promise.all([
      supabase.from('profiles').select('*').order('created_at'),
      supabase.from('event_types').select('id, name, description').order('name'),
      supabase.from('preference_options').select('id, label').order('label'),
      supabase.from('settings').select('default_guest_limit').maybeSingle(),
    ]);
    if (people.error) throw people.error;
    return {
      people: (people.data ?? []) as Profile[],
      events: (events.data ?? []) as EventType[],
      prefs: (prefs.data ?? []) as PreferenceOption[],
      guestLimit: (settings.data?.default_guest_limit as number | undefined) ?? 2,
    };
  }, []);

  const [guestLimit, setGuestLimit] = useState(2);
  useEffect(() => { if (data) setGuestLimit(data.guestLimit); }, [data]);

  const people = data?.people ?? [];
  const pending = people.filter((p) => p.status === 'pending');
  const approved = people.filter((p) => p.status === 'approved');
  const rejected = people.filter((p) => p.status === 'rejected');

  return (
    <div className="stack">
      <div className="page-head">
        <h2>Captains</h2>
        <button className="primary" onClick={() => navigate('/new')}>+ Add sail</button>
      </div>
      <ErrorNote error={error} onClose={() => setError(null)} />

      <Section title={`Waiting for approval (${pending.length})`}>
        {pending.length === 0 && <p className="muted small">No one waiting.</p>}
        <ul className="list">
          {pending.map((p) => (
            <li key={p.id} className="row between wrap">
              <span><strong>{displayName(p)}</strong><span className="muted small"> · {p.email} · {fmtStamp(p.created_at)}</span></span>
              <span className="row gap-s">
                <button className="small-btn primary" disabled={busy} onClick={() => act(() => rpc('set_account_status', { p_user: p.id, p_status: 'approved' }))}>Approve</button>
                <button className="small-btn link" disabled={busy} onClick={() => act(() => rpc('set_account_status', { p_user: p.id, p_status: 'rejected' }))}>Decline</button>
              </span>
            </li>
          ))}
        </ul>
      </Section>

      <Section title={`Members (${approved.length})`}>
        <ul className="list">
          {approved.map((p) => (
            <li key={p.id} className="row between wrap">
              <span>{displayName(p)} {p.role === 'captain' && <span className="badge good">Captain</span>}
                <span className="muted small"> · {p.email}{p.phone ? ` · ${p.phone}` : ''}</span></span>
              {p.id !== me?.id && (
                <span className="row gap-s">
                  <button className="small-btn link" disabled={busy} onClick={() =>
                    act(() => rpc('set_role', { p_user: p.id, p_role: p.role === 'captain' ? 'passenger' : 'captain' }))}>
                    {p.role === 'captain' ? 'Make passenger' : 'Make captain'}
                  </button>
                  <button className="small-btn link" disabled={busy} onClick={() =>
                    confirm(`Remove ${displayName(p)}'s access?`) && act(() => rpc('set_account_status', { p_user: p.id, p_status: 'rejected' }))}>
                    Remove access
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Guests">
        <form className="stack-s" onSubmit={(e) => { e.preventDefault(); act(() => rpc('set_default_guest_limit', { p_limit: guestLimit })); }}>
          <label>Guests each passenger can bring
            <select value={guestLimit} onChange={(e) => setGuestLimit(Number(e.target.value))}>
              {[0, 1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n === 0 ? 'No guests' : n}</option>)}
            </select>
          </label>
          <p className="muted small m0">New sails start with this number. You can change it on each sail.</p>
          <button className="secondary" disabled={busy || guestLimit === data?.guestLimit}>Save</button>
        </form>
      </Section>

      <Section title="Special events">
        <p className="muted small">The choices captains see when tagging a sail. The description shows on the sail and in the new-sail email. Renaming updates sails that already use the name.</p>
        <EventList events={data?.events ?? []} busy={busy} act={act} />
      </Section>

      <Section title="Passenger preferences">
        <p className="muted small">Options passengers can pick on their Profile. Captains see picks next to names on each sail.</p>
        <EditableList busy={busy} addLabel="New option, e.g. Vegan"
          items={data?.prefs ?? []}
          onAdd={(label) => act(() => rpc('add_preference_option', { p_label: label }))}
          onRename={(id, label) => act(() => rpc('rename_preference_option', { p_id: id, p_label: label }))}
          onDelete={(id) => act(() => rpc('delete_preference_option', { p_id: id }))}
          deleteWarning={(l) => `Remove “${l}”? Anyone who picked it will have it cleared.`} />
      </Section>

      {rejected.length > 0 && (
        <Section title={`Declined (${rejected.length})`}>
          <ul className="list">
            {rejected.map((p) => (
              <li key={p.id} className="row between">
                <span>{displayName(p)} <span className="muted small">· {p.email}</span></span>
                <button className="small-btn link" disabled={busy} onClick={() => act(() => rpc('set_account_status', { p_user: p.id, p_status: 'approved' }))}>Approve</button>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

/** #23: special events with a name and a short description. */
function EventList({ events, busy, act }: {
  events: EventType[]; busy: boolean; act: (fn: () => Promise<unknown>) => Promise<void>;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');

  return (
    <div className="stack-s">
      <ul className="list">
        {events.map((ev) => (
          <li key={ev.id}>
            {editing === ev.id ? (
              <form className="stack-s" onSubmit={(e) => {
                e.preventDefault();
                act(() => rpc('update_event_type', { p_id: ev.id, p_name: name, p_description: desc })).then(() => setEditing(null));
              }}>
                <label>Name<input value={name} onChange={(e) => setName(e.target.value)} required /></label>
                <label>Description<input value={desc} maxLength={200} onChange={(e) => setDesc(e.target.value)} placeholder="e.g. Sushi served on the boat" /></label>
                <div className="row gap-s">
                  <button className="small-btn primary" disabled={busy || !name.trim()}>Save</button>
                  <button type="button" className="small-btn link" onClick={() => setEditing(null)}>Cancel</button>
                </div>
              </form>
            ) : (
              <div className="row between">
                <span>
                  <strong>{ev.name}</strong>
                  {ev.description ? <span className="muted small"> · {ev.description}</span> : <span className="muted small"> · no description</span>}
                </span>
                <span className="row gap-s">
                  <button className="small-btn link" disabled={busy} onClick={() => { setEditing(ev.id); setName(ev.name); setDesc(ev.description ?? ''); }}>Edit</button>
                  <button className="small-btn link" disabled={busy} onClick={() =>
                    confirm(`Remove “${ev.name}” from the list? Sails already tagged with it keep the tag.`) &&
                    act(() => rpc('delete_event_type', { p_id: ev.id }))}>Delete</button>
                </span>
              </div>
            )}
          </li>
        ))}
        {events.length === 0 && <li className="muted small">Nothing on the list yet.</li>}
      </ul>
      <form className="stack-s" onSubmit={(e) => {
        e.preventDefault();
        if (!newName.trim()) return;
        act(() => rpc('add_event_type', { p_name: newName, p_description: newDesc || null })).then(() => { setNewName(''); setNewDesc(''); });
      }}>
        <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New event, e.g. Regatta" aria-label="New event name" />
        <input value={newDesc} maxLength={200} onChange={(e) => setNewDesc(e.target.value)} placeholder="Short description (optional)" aria-label="New event description" />
        <button className="secondary" disabled={busy || !newName.trim()}>Add event</button>
      </form>
    </div>
  );
}
