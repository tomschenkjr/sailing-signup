import { rpc, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import { navigate } from '../lib/router';
import { displayName, fmtStamp } from '../lib/format';
import type { Profile } from '../lib/types';
import { ErrorNote, Section, useLoader } from '../components';

export default function Admin() {
  const { profile: me } = useSession();
  const { data, error, setError, busy, act } = useLoader(async () => {
    const { data, error } = await supabase.from('profiles').select('*').order('created_at');
    if (error) throw error;
    return (data ?? []) as Profile[];
  }, []);

  const pending = data?.filter((p) => p.status === 'pending') ?? [];
  const approved = data?.filter((p) => p.status === 'approved') ?? [];
  const rejected = data?.filter((p) => p.status === 'rejected') ?? [];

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
              <span>{displayName(p)} {p.role === 'sailor' && <span className="badge good">Sailor</span>}
                <span className="muted small"> · {p.email}{p.phone ? ` · ${p.phone}` : ''}</span></span>
              {p.id !== me?.id && (
                <span className="row gap-s">
                  <button className="small-btn link" disabled={busy} onClick={() =>
                    act(() => rpc('set_role', { p_user: p.id, p_role: p.role === 'sailor' ? 'passenger' : 'sailor' }))}>
                    {p.role === 'sailor' ? 'Make passenger' : 'Make sailor'}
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
