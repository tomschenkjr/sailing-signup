import { useEffect, useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import { navigate } from '../lib/router';
import { LOCK_CHOICES, displayName, fmtStamp } from '../lib/format';
import type { EventType, MemberTier, PreferenceOption, Profile } from '../lib/types';
import { EditableList, ErrorNote, Section, useLoader } from '../components';
import { Button, FormField } from '../ui/controls';
import { Avatar } from '../ui/seating';
import { EventImageEditor } from './EventImageEditor';
import { TierBadge, TierSelect, type Tier } from './Tiers';
import '../styles/captain.css';

// #15: the captains-only area (formerly "Admin").
export default function Captains() {
  const { profile: me } = useSession();
  const [prefCategory, setPrefCategory] = useState('food');
  const { data, error, setError, busy, act } = useLoader(async () => {
    const [people, events, prefs, settings, tiers] = await Promise.all([
      supabase.from('profiles').select('*').order('created_at'),
      supabase.from('event_types').select('id, name, description, details, image_path, image_alt_text').order('name'),
      supabase.from('preference_options').select('id, label, category').order('label'),
      supabase.from('settings').select('default_guest_limit, default_lock_hours, default_tier2_days, default_tier3_days').maybeSingle(),
      supabase.from('member_tiers').select('user_id, tier'),   // #64: captains only
    ]);
    if (people.error) throw people.error;
    return {
      people: (people.data ?? []) as Profile[],
      events: (events.data ?? []) as EventType[],
      prefs: (prefs.data ?? []) as PreferenceOption[],
      guestLimit: (settings.data?.default_guest_limit as number | undefined) ?? 2,
      lockHours: (settings.data?.default_lock_hours as number | undefined) ?? 3,
      tier2Days: (settings.data?.default_tier2_days as number | undefined) ?? 14,
      tier3Days: (settings.data?.default_tier3_days as number | undefined) ?? 21,
      tiers: new Map(((tiers.data ?? []) as MemberTier[]).map((t) => [t.user_id, t.tier])),
    };
  }, []);

  const [guestLimit, setGuestLimit] = useState(2);
  const [lockHours, setLockHours] = useState(3);
  const [tier2Days, setTier2Days] = useState(14);
  const [tier3Days, setTier3Days] = useState(21);
  // #64: the tier each waiting person will get when approved (3 unless a captain picks another).
  const [approveTier, setApproveTier] = useState<Record<string, Tier>>({});
  useEffect(() => { if (data) { setGuestLimit(data.guestLimit); setLockHours(data.lockHours); setTier2Days(data.tier2Days); setTier3Days(data.tier3Days); } }, [data]);

  const people = data?.people ?? [];
  const pending = people.filter((p) => p.status === 'pending');
  const approved = people.filter((p) => p.status === 'approved');
  const rejected = people.filter((p) => p.status === 'rejected');

  return (
    <div className="stack captain-screen captain-menu">
      <header className="captain-page-heading">
        <h1>Captains</h1>
        <Button onClick={() => navigate('/new')}>+ New sail</Button>
      </header>
      <ErrorNote error={error} onClose={() => setError(null)} />

      <Section title="Waiting for approval" right={<span className="captain-pending-count" aria-label={`${pending.length} waiting`}>{pending.length}</span>}>
        {pending.length === 0 && <p className="muted small">No one waiting.</p>}
        {pending.length > 0 && <p className="muted small m0">Pick a passenger’s tier as you approve them. Only captains see tiers.</p>}
        {pending.length > 0 && (
          <ul className="captain-approvals">
            {pending.map((p) => (
              <li key={p.id}>
                <div className="captain-person">
                  <Avatar name={displayName(p)} />
                  <div>
                    <strong>{displayName(p)}</strong>
                    <p className="muted small m0">{p.email} · Asked {fmtStamp(p.created_at)}</p>
                  </div>
                </div>
                <div className="captain-actions">
                  {p.role === 'passenger' && (
                    <TierSelect who={displayName(p)} value={approveTier[p.id] ?? 3} disabled={busy}
                      onChange={(tier) => setApproveTier({ ...approveTier, [p.id]: tier })} />
                  )}
                  <Button disabled={busy} onClick={() => act(() => p.role === 'passenger'
                    ? rpc('approve_member', { p_user: p.id, p_tier: approveTier[p.id] ?? 3 })
                    : rpc('set_account_status', { p_user: p.id, p_status: 'approved' }))}
                    aria-label={`Approve ${displayName(p)}`}>Approve</Button>
                  <Button variant="secondary" disabled={busy} onClick={() => act(() => rpc('set_account_status', { p_user: p.id, p_status: 'rejected' }))}
                    aria-label={`Decline ${displayName(p)}`}>Decline</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Members" right={<a className="link small captain-all-users" href="#/captains/users">All users ({people.length}) →</a>}>
        <p className="muted small m0">{approved.length} approved. See everyone, including people without access, and remove someone from the app under All users.</p>
        <ul className="list captain-member-list">
          {approved.map((p) => (
            <li key={p.id}>
              <div className="captain-person">
                <Avatar name={displayName(p)} variant={p.role} />
                <div>
                  <div className="row wrap gap-s">
                    <strong>{displayName(p)}</strong>
                    {p.role === 'captain' && <span className="captain-view-label">Captain</span>}
                    {p.role === 'passenger' && <TierBadge tier={data?.tiers.get(p.id)} />}
                  </div>
                  <p className="muted small m0">{p.email}{p.phone ? ` · ${p.phone}` : ''}</p>
                  {(p.previous_emails ?? []).length > 0 && <p className="muted small m0">Previously {p.previous_emails.join(', ')}</p>}
                </div>
              </div>
              {p.id !== me?.id && (
                <div className="captain-actions">
                  {p.role === 'passenger' && (
                    <TierSelect who={displayName(p)} value={data?.tiers.get(p.id) ?? null} disabled={busy}
                      onChange={(tier) => act(() => rpc('set_tier', { p_user: p.id, p_tier: tier }))} />
                  )}
                  <Button variant="ghost" disabled={busy} aria-label={`Make ${displayName(p)} ${p.role === 'captain' ? 'a passenger' : 'a captain'}`}
                    onClick={() =>
                      act(() => rpc('set_role', { p_user: p.id, p_role: p.role === 'captain' ? 'passenger' : 'captain' }))}>
                    {p.role === 'captain' ? 'Make passenger' : 'Make captain'}
                  </Button>
                  <Button variant="ghost" className="captain-remove" disabled={busy} aria-label={`Remove access for ${displayName(p)}`}
                    onClick={() =>
                      confirm(`Remove ${displayName(p)}'s access?`) && act(() => rpc('set_account_status', { p_user: p.id, p_status: 'rejected' }))}>
                    Remove access
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Defaults for new sails">
        <form className="captain-actions" onSubmit={(e) => { e.preventDefault(); act(() => rpc('set_default_guest_limit', { p_limit: guestLimit })); }}>
          <FormField label="Guests per passenger" hint="You can change this number on each sail.">
            {(control) => (
              <select {...control} value={guestLimit} onChange={(e) => setGuestLimit(Number(e.target.value))}>
                {guestLimit > 5 && <option value={guestLimit}>{guestLimit}</option>}
                {[0, 1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n === 0 ? 'No guests' : n}</option>)}
              </select>
            )}
          </FormField>
          <Button type="submit" variant="secondary" disabled={busy || guestLimit === data?.guestLimit}>Save default</Button>
        </form>
        <form className="captain-actions" onSubmit={(e) => { e.preventDefault(); act(() => rpc('set_default_lock_hours', { p_hours: lockHours })); }}>
          <FormField label="Close sign-ups" hint="Before the start, passengers can no longer sign up or add guests, but can still drop out. Captains can always add people. You can change this on each sail.">
            {(control) => (
              <select {...control} value={lockHours} onChange={(e) => setLockHours(Number(e.target.value))}>
                {!LOCK_CHOICES.includes(lockHours) && <option value={lockHours}>{lockHours} hours before</option>}
                {LOCK_CHOICES.map((n) => <option key={n} value={n}>{n === 0 ? 'At the start' : `${n} hour${n === 1 ? '' : 's'} before`}</option>)}
              </select>
            )}
          </FormField>
          <Button type="submit" variant="secondary" disabled={busy || lockHours === data?.lockHours}>Save default</Button>
        </form>
        <form className="captain-actions" onSubmit={(e) => { e.preventDefault(); act(() => rpc('set_default_tier_windows', { p_tier2_days: tier2Days, p_tier3_days: tier3Days })); }}>
          <FormField label="Tier 2 can sign up (days after posting)" hint="Tier 1 can sign up as soon as a sail is posted. A sail starting before tier 3 opens is open to everyone at once. You can change this on each new sail.">
            {(control) => <input {...control} type="number" inputMode="numeric" min={0} max={365} value={tier2Days}
              onChange={(e) => setTier2Days(Number(e.target.value))} />}
          </FormField>
          <FormField label="Tier 3 can sign up (days after posting)" hint="On or after the tier 2 day.">
            {(control) => <input {...control} type="number" inputMode="numeric" min={tier2Days} max={365} value={tier3Days}
              onChange={(e) => setTier3Days(Number(e.target.value))} />}
          </FormField>
          <Button type="submit" variant="secondary"
            disabled={busy || (tier2Days === data?.tier2Days && tier3Days === data?.tier3Days) || tier3Days < tier2Days}>Save default</Button>
        </form>
      </Section>

      <Section title="Special events">
        <p className="muted small">The choices captains see when tagging a sail. The description shows on the sail and in the new-sail email. Renaming updates sails that already use the name.</p>
        <EventList events={data?.events ?? []} busy={busy} act={act} />
      </Section>

      <Section title="Passenger preferences">
        <p className="muted small">Options passengers can pick on their Profile. Captains see picks next to names on each sail.</p>
        <FormField label="Category for new options" hint="Food options show on the food step of profile setup.">
          {(field) => <select {...field} value={prefCategory} onChange={(e) => setPrefCategory(e.target.value)}>
            <option value="food">Food and drink</option>
            <option value="comfort">Comfort</option>
            <option value="other">Other</option>
          </select>}
        </FormField>
        <EditableList busy={busy} addLabel="New option, e.g. Kosher"
          items={(data?.prefs ?? []).map((o) => ({ id: o.id, label: o.label }))}
          onAdd={(label) => act(() => rpc('add_preference_option', { p_label: label, p_category: prefCategory }))}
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
  const [details, setDetails] = useState('');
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
                void act(async () => {
                  await rpc('update_event_type_details', { p_id: ev.id, p_name: name, p_description: desc, p_details: details });
                  setEditing(null);
                });
              }}>
                <label>Name<input value={name} onChange={(e) => setName(e.target.value)} required /></label>
                <label>Description<input value={desc} maxLength={200} onChange={(e) => setDesc(e.target.value)} placeholder="e.g. Sushi served on the boat" /></label>
                <FormField label="Event details">
                  {(field) => <textarea {...field} value={details} maxLength={2500} rows={4}
                    onChange={(event) => setDetails(event.target.value)} />}
                </FormField>
                <div className="row gap-s">
                  <button className="small-btn primary" disabled={busy || !name.trim()}>Save</button>
                  <button type="button" className="small-btn link" onClick={() => setEditing(null)}>Cancel</button>
                </div>
              </form>
            ) : (
              <div className="captain-event-row">
                <div>
                  <strong>{ev.name}</strong>
                  {ev.description && <p className="muted small m0">{ev.description}</p>}
                </div>
                <div className="captain-actions">
                  <Button variant="ghost" disabled={busy} aria-label={`Edit ${ev.name}`}
                    onClick={() => { setEditing(ev.id); setName(ev.name); setDesc(ev.description ?? ''); setDetails(ev.details ?? ''); }}>Edit</Button>
                  <Button variant="ghost" className="captain-remove" disabled={busy} aria-label={`Delete ${ev.name}`} onClick={() =>
                    confirm(`Remove “${ev.name}” from the list? Sails already tagged with it keep the tag.`) &&
                    act(() => rpc('delete_event_type', { p_id: ev.id }))}>Delete</Button>
                </div>
              </div>
            )}
            <EventImageEditor event={ev} busy={busy} act={act} />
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
