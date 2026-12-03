import { rpc, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import { navigate } from '../lib/router';
import { displayName, fmtStamp } from '../lib/format';
import type { EventType, PreferenceOption, Profile } from '../lib/types';
import { EditableList, ErrorNote, Section, useLoader } from '../components';

export default function Admin() {
  const { profile: me } = useSession();
  const { data, error, setError, busy, act } = useLoader(async () => {
    const [people, events, prefs] = await Promise.all([
      supabase.from('profiles').select('*').order('created_at'),
      supabase.from('event_types').select('id, name').order('name'),
      supabase.from('preference_options').select('id, label').order('label'),
    ]);
    if (people.error) throw people.error;
    return {
      people: (people.data ?? []) as Profile[],
      events: (events.data ?? []) as EventType[],
      prefs: (prefs.data ?? []) as PreferenceOption[],
    };
  }, []);

  const people = data?.people ?? [];
  const pending = people.filter((p) => p.status === 'pending');
  const approved = people.filter((p) => p.status === 'approved');
  const rejected = people.filter((p) => p.status === 'rejected');

  return (
    <div className="stack">
      <div className="page-head">
        <h2>Admin</h2>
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
              <span>{displayName(p)} {p.role === 'sailor' && <span className="badge good">Captain</span>}
                <span className="muted small"> · {p.email}{p.phone ? ` · ${p.phone}` : ''}</span></span>
              {p.id !== me?.id && (
                <span className="row gap-s">
                  <button className="small-btn link" disabled={busy} onClick={() =>
                    act(() => rpc('set_role', { p_user: p.id, p_role: p.role === 'sailor' ? 'passenger' : 'sailor' }))}>
                    {p.role === 'sailor' ? 'Make passenger' : 'Make captain'}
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

      <Section title="Special events">
        <p className="muted small">The choices captains see when tagging a sail. Renaming updates sails that already use the name.</p>
        <EditableList busy={busy} addLabel="New event, e.g. Regatta"
          items={(data?.events ?? []).map((e) => ({ id: e.id, label: e.name }))}
          onAdd={(name) => act(() => rpc('add_event_type', { p_name: name }))}
          onRename={(id, name) => act(() => rpc('rename_event_type', { p_id: id, p_name: name }))}
          onDelete={(id) => act(() => rpc('delete_event_type', { p_id: id }))}
          deleteWarning={(l) => `Remove “${l}” from the list? Sails already tagged with it keep the tag.`} />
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
