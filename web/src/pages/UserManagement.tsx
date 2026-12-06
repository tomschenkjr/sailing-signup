import { useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import { displayName, fmtStamp } from '../lib/format';
import type { MemberTier, Profile } from '../lib/types';
import { ErrorNote, Section, useLoader } from '../components';
import { Button, FormField } from '../ui/controls';
import { Avatar, StatusBadge } from '../ui/seating';
import { TierBadge, TierSelect, type Tier } from './Tiers';
import '../styles/captain.css';

type Filter = 'all' | 'approved' | 'pending' | 'rejected';
const FILTERS: [Filter, string][] = [['all', 'Everyone'], ['approved', 'Approved'], ['pending', 'Waiting for approval'], ['rejected', 'No access']];
const STATUS: Record<Profile['status'], [string, 'good' | 'calm' | 'warn']> = {
  approved: ['Approved', 'good'], pending: ['Waiting', 'calm'], rejected: ['No access', 'warn'],
};

// #53: every account in the database, approved or not, with the heavier actions.
export default function UserManagement() {
  const { profile: me } = useSession();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [approveTier, setApproveTier] = useState<Record<string, Tier>>({});
  const { data, error, setError, busy, act } = useLoader(async () => {
    const [rows, tierRows] = await Promise.all([
      supabase.from('profiles').select('*').order('created_at', { ascending: false }),
      supabase.from('member_tiers').select('user_id, tier'),   // #64: captains only
    ]);
    if (rows.error) throw rows.error;
    return {
      people: (rows.data ?? []) as Profile[],
      tiers: new Map(((tierRows.data ?? []) as MemberTier[]).map((t) => [t.user_id, t.tier])),
    };
  }, []);

  const people = data?.people ?? [];
  const tierOf = (id: string) => data?.tiers.get(id) ?? null;
  const q = query.trim().toLowerCase();
  const shown = people.filter((p) => (filter === 'all' || p.status === filter) && (!q
    || p.full_name.toLowerCase().includes(q) || p.email.toLowerCase().includes(q)
    || (p.previous_emails ?? []).some((e) => e.toLowerCase().includes(q))));

  const removeFromApp = (p: Profile) => {
    const who = displayName(p);
    if (!confirm(`Remove ${who} from the app?\n\nThis deletes their account. Their seats and guests on upcoming sails are freed `
      + 'for the waitlist. Past sails keep them as “Former member”. They could sign up again later as a new member.')) return;
    void act(() => rpc('remove_from_app', { p_user: p.id }));
  };

  return (
    <div className="stack captain-screen captain-menu captain-users">
      <a href="#/captains" className="link captain-back">← Captains</a>
      <header className="captain-page-heading">
        <h1>All users</h1>
        <span className="muted small">{people.length} in the app</span>
      </header>
      <ErrorNote error={error} onClose={() => setError(null)} />

      <Section title="Find someone">
        <div className="captain-actions captain-users-filters">
          <FormField label="Search">
            {(control) => <input {...control} type="search" value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder="Name or email" />}
          </FormField>
          <FormField label="Show">
            {(control) => (
              <select {...control} value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
                {FILTERS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label} ({value === 'all' ? people.length : people.filter((p) => p.status === value).length})
                  </option>
                ))}
              </select>
            )}
          </FormField>
        </div>
      </Section>

      <Section title={filter === 'all' ? 'Everyone' : FILTERS.find(([v]) => v === filter)![1]}
        right={<span className="muted small">{shown.length}</span>}>
        {!data && <p className="muted small">Loading…</p>}
        {data && shown.length === 0 && <p className="muted small">No one matches.</p>}
        <ul className="captain-approvals captain-user-list">
          {shown.map((p) => {
            const [label, tone] = STATUS[p.status];
            const self = p.id === me?.id;
            const who = displayName(p);
            return (
              <li key={p.id}>
                <div className="captain-person">
                  <Avatar name={who} variant={p.role === 'captain' ? 'captain' : 'passenger'} />
                  <div>
                    <div className="row wrap gap-s">
                      <strong>{who}{self && ' (you)'}</strong>
                      {p.role === 'captain' && <span className="captain-view-label">Captain</span>}
                      <StatusBadge tone={tone}>{label}</StatusBadge>
                      {p.role === 'passenger' && <TierBadge tier={tierOf(p.id)} />}
                    </div>
                    <p className="muted small m0">{p.email}{p.phone ? ` · ${p.phone}` : ''}</p>
                    {(p.previous_emails ?? []).length > 0 && (
                      <p className="muted small m0">Previously {p.previous_emails.join(', ')}</p>
                    )}
                    <p className="muted small m0">
                      Joined {fmtStamp(p.created_at)}
                      {p.role === 'captain' && <> · Account id <code className="captain-user-id">{p.id}</code></>}
                    </p>
                  </div>
                </div>
                {!self && (
                  <div className="captain-actions">
                    {p.role === 'passenger' && (p.status === 'approved' ? (
                      <TierSelect who={who} value={tierOf(p.id)} disabled={busy}
                        onChange={(tier) => act(() => rpc('set_tier', { p_user: p.id, p_tier: tier }))} />
                    ) : (
                      <TierSelect who={who} value={approveTier[p.id] ?? tierOf(p.id) ?? 3} disabled={busy}
                        onChange={(tier) => setApproveTier({ ...approveTier, [p.id]: tier })} />
                    ))}
                    {p.status !== 'approved' && (
                      <Button disabled={busy} aria-label={`Approve access for ${who}`}
                        onClick={() => act(() => p.role === 'passenger'
                          ? rpc('approve_member', { p_user: p.id, p_tier: approveTier[p.id] ?? tierOf(p.id) ?? 3 })
                          : rpc('set_account_status', { p_user: p.id, p_status: 'approved' }))}>
                        Approve access
                      </Button>
                    )}
                    {p.status === 'approved' && (
                      <Button variant="secondary" disabled={busy} aria-label={`Remove access for ${who}`}
                        onClick={() => confirm(`Remove ${who}'s access? Their account stays, and you can approve them again later.`)
                          && act(() => rpc('set_account_status', { p_user: p.id, p_status: 'rejected' }))}>
                        Remove access
                      </Button>
                    )}
                    {p.role === 'captain' ? (
                      <Button variant="ghost" disabled={busy} aria-label={`Make ${who} a passenger`}
                        onClick={() => act(() => rpc('set_role', { p_user: p.id, p_role: 'passenger' }))}>
                        Make passenger
                      </Button>
                    ) : (
                      <Button variant="ghost" className="captain-remove" disabled={busy} aria-label={`Remove ${who} from the app`}
                        onClick={() => removeFromApp(p)}>
                        Remove from App
                      </Button>
                    )}
                  </div>
                )}
                {!self && p.role === 'captain' && (
                  <p className="muted small m0">To remove a captain from the app, make them a passenger first.</p>
                )}
              </li>
            );
          })}
        </ul>
      </Section>
    </div>
  );
}
