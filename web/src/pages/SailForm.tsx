import { useEffect, useState } from 'react';
import { useSession } from '../lib/session';
import { rpc, supabase } from '../lib/supabase';
import { navigate } from '../lib/router';
import { LOCK_CHOICES, toLocalInput } from '../lib/format';
import type { BringItem, EventType, Member, Sail } from '../lib/types';
import { ChipInput, Section } from '../components';
import { Button, FormField, ToggleChip, ToggleSwitch } from '../ui/controls';
import { SeatStrip } from '../ui/seating';
import '../styles/captain.css';

const DEFAULT_LOCATION = 'Burnham Harbor, 500 E Waldron Dr';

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
  const [location, setLocation] = useState('');
  const [mapPin, setMapPin] = useState('');
  const [bringNote, setBringNote] = useState<string | null>(null);   // legacy free-text note, kept as-is
  const [chips, setChips] = useState<string[]>([]);
  const [existingItems, setExistingItems] = useState<BringItem[]>([]);
  const [held, setHeld] = useState(1);
  const [captains, setCaptains] = useState<Member[]>([]);
  const [aboard, setAboard] = useState<Set<string>>(new Set());
  const [notify, setNotify] = useState(true);
  const [guestLimit, setGuestLimit] = useState(2);
  const [savedLock, setSavedLock] = useState<number | null>(null);
  const [lockHours, setLockHours] = useState<number | null>(null);   // #60: null follows the captains' default
  const [tier2Days, setTier2Days] = useState(14);   // #75: per-sail early-access windows, start from the defaults
  const [tier3Days, setTier3Days] = useState(21);
  const [alertCount, setAlertCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    supabase.from('event_types').select('id, name, description').order('name').then(({ data }) => setEvents((data ?? []) as EventType[]));
    if (!editing) {
      // #22: start from the captain's last meeting spot, else the home harbor.
      supabase.from('sails').select('location').eq('created_by', profile?.id ?? '').not('location', 'is', null)
        .order('created_at', { ascending: false }).limit(1).maybeSingle()
        .then(({ data }) => setLocation((prev) => prev || (data?.location as string | undefined) || DEFAULT_LOCATION));
      supabase.from('settings').select('default_guest_limit, default_tier2_days, default_tier3_days').maybeSingle()
        .then(({ data }) => {
          if (!data) return;
          setGuestLimit(data.default_guest_limit as number);
          setTier2Days(data.default_tier2_days as number); setTier3Days(data.default_tier3_days as number);
        });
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
        setLocation(s.location ?? '');
        setMapPin(s.meeting_latitude != null && s.meeting_longitude != null
          ? `${s.meeting_latitude}, ${s.meeting_longitude}` : '');
        setTag(s.event_tag ?? ''); setDetails(s.details ?? ''); setBringNote(s.bring_note); setGuestLimit(s.guest_limit); setLockHours(s.lock_hours_before); setSavedLock(s.lock_hours_before);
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
      const place = location.trim();
      let latitude: number | null = null;
      let longitude: number | null = null;
      if (place && mapPin.trim()) {
        const coordinates = mapPin.split(',').map((value) => value.trim());
        const [lat, lon] = coordinates.map(Number);
        if (coordinates.length !== 2 || coordinates.some((value) => !value)
          || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85 || Math.abs(lon) > 180) {
          throw new Error('Enter the map pin as latitude, longitude (for example 41.8535, -87.6102167).');
        }
        latitude = lat;
        longitude = lon;
      }
      const meetingSpot = { p_location: place || null, p_latitude: latitude, p_longitude: longitude };
      if (editing) {
        await rpc('update_sail_with_meeting_spot', {
          ...meetingSpot,
          p_sail: sailId, p_title: title, p_starts_at: new Date(start).toISOString(), p_ends_at: endIso(),
          p_event_tag: tag, p_details: details || null, p_bring_note: bringNote, p_guest_limit: guestLimit,
        });
        // Sync bring chips: add new ones, remove ones that were taken off.
        const removed = existingItems.filter((i) => !chips.includes(i.label));
        const added = chips.filter((c) => !existingItems.some((i) => i.label === c));
        for (const i of removed) await rpc('delete_bring_item', { p_item: i.id });
        for (const label of added) await rpc('add_bring_item', { p_sail: sailId, p_label: label, p_claim: false });
        if (lockHours !== savedLock) await rpc('set_sail_lock_hours', { p_sail: sailId, p_hours: lockHours });
        navigate(`/sail/${sailId}`);
      } else {
        const id = await rpc<string>('create_sail_with_meeting_spot', {
          ...meetingSpot,
          p_title: title, p_starts_at: new Date(start).toISOString(), p_ends_at: endIso(),
          p_event_tag: tag || null, p_details: details || null, p_bring_note: null,
          p_held_seats: held, p_captain_ids: [...aboard], p_notify: notify, p_bring_items: chips, p_guest_limit: guestLimit,
          p_tier2_days: tier2Days, p_tier3_days: tier3Days,
        });
        if (lockHours !== null) await rpc('set_sail_lock_hours', { p_sail: id, p_hours: lockHours });
        navigate(`/sail/${id}`);
      }
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  const passengerSeats = 12 - aboard.size - held;
  const claimedRemoved = existingItems.filter((i) => i.claimed_by && !chips.includes(i.label));
  const eventDescription = events.find((event) => event.name === tag)?.description;
  const announceLabel = alertCount === null ? 'Email members' : `Email ${alertCount} ${alertCount === 1 ? 'person' : 'people'}`;

  const seats = [
    ...Array.from(aboard, (id) => ({ kind: 'captain' as const, you: id === profile?.id })),
    ...Array.from({ length: held }, () => ({ kind: 'held' as const })),
  ];
  const toggleCaptain = (id: string) => setAboard((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <form className="stack captain-screen captain-edit-form" onSubmit={submit}>
      <header className="captain-page-heading">
        <h1>{editing ? 'Edit sail' : 'New sail'}</h1>
        <a href={editing ? `#/sail/${sailId}` : '#/'} className="link captain-back">Cancel</a>
      </header>

      <Section title="Sail details">
        <FormField label="Title">
          {(control) => <input {...control} value={title} onChange={(event) => setTitle(event.target.value)} required />}
        </FormField>
        <div className="captain-date-fields">
          <FormField label="Starts">
            {(control) => <input {...control} type="datetime-local" value={start} onChange={(event) => setStart(event.target.value)} required />}
          </FormField>
          {editing ? (
            <FormField label="Ends">
              {(control) => <input {...control} type="datetime-local" value={end} onChange={(event) => setEnd(event.target.value)} required />}
            </FormField>
          ) : (
            <FormField label="Length (hours)">
              {(control) => <input {...control} type="number" min={1} max={12} step={0.5} value={hours} onChange={(event) => setHours(Number(event.target.value))} />}
            </FormField>
          )}
        </div>
        <FormField label="Meeting spot (optional)" hint="Include the harbor, gate, and dock or slip if you know them.">
          {(control) => <input {...control} value={location} maxLength={300} onChange={(event) => setLocation(event.target.value)} />}
        </FormField>
        {location.trim() && <FormField label="Map pin (optional)" hint="Paste latitude, longitude from a map to show a preview of the exact spot.">
          {(control) => <input {...control} value={mapPin} onChange={(event) => setMapPin(event.target.value)}
            placeholder="41.8535, -87.6102167" />}
        </FormField>}
      </Section>

      <Section title="Special event" right={<a className="link captain-back" href="#/captains">Edit event list</a>}>
        <div className="chips" role="group" aria-label="Special event">
          <ToggleChip selected={!tag} onClick={() => setTag('')}>None</ToggleChip>
          {tag && !events.some((event) => event.name === tag) && <ToggleChip selected disabled>{tag}</ToggleChip>}
          {events.map((event) => (
            <ToggleChip key={event.id} selected={tag === event.name} onClick={() => setTag(event.name)}>{event.name}</ToggleChip>
          ))}
        </div>
        {eventDescription && <p className="captain-event-description m0">{eventDescription}</p>}
        <FormField label="Details">
          {(control) => <textarea {...control} rows={3} value={details} onChange={(event) => setDetails(event.target.value)} placeholder="Plan for the day…" />}
        </FormField>
        <div className="stack-s" role="group" aria-labelledby="captain-bring-label">
          <span className="label" id="captain-bring-label">What to bring</span>
          <ChipInput chips={chips} onChange={setChips} placeholder="Type an item and press Enter, e.g. Ice" />
          <p className="muted small m0">Passengers can claim an item to bring.</p>
          {claimedRemoved.length > 0 && (
            <p className="error-text small m0">Removing {claimedRemoved.map((item) => item.label).join(', ')}, which someone already said they’d bring.</p>
          )}
          {bringNote && <p className="muted small m0">Earlier note: “{bringNote}”</p>}
        </div>
      </Section>

      <Section title="Seats" right={!editing && <span className="small" aria-live="polite">{Math.max(0, passengerSeats)} passenger seats</span>}>
        {editing ? <p className="muted small m0">Change captains and held seats from the sail page.</p> : (
          <>
            <SeatStrip seats={seats} />
            {captains.length > 0 && (
              <div className="stack-s">
                <strong>Captains aboard</strong>
                <div className="chips" role="group" aria-label="Captains aboard">
                  {captains.map((captain) => (
                    <ToggleChip key={captain.id} selected={aboard.has(captain.id)} onClick={() => toggleCaptain(captain.id)}>
                      {aboard.has(captain.id) && <span aria-hidden="true">✓</span>}{captain.full_name || captain.email}
                    </ToggleChip>
                  ))}
                </div>
              </div>
            )}
            <SeatStepper label="Held seats" hint="Reserve seats to give to someone later."
              value={held} max={Math.max(0, 12 - aboard.size)} onChange={setHeld} />
            {passengerSeats < 0 && <p className="error-text m0" role="alert">Reduce captains or held seats to fit 12 aboard.</p>}
          </>
        )}
        <SeatStepper label="Guests per passenger" hint="Guests take passenger seats. If a party doesn’t fit, the rest go on the waitlist."
          value={guestLimit} max={5} onChange={setGuestLimit} />
        <FormField label="Close sign-ups" hint="After this, only captains add people. Passengers can still drop out.">
          {(control) => (
            <select {...control} value={lockHours ?? ''} onChange={(e) => setLockHours(e.target.value === '' ? null : Number(e.target.value))}>
              <option value="">Captains’ default</option>
              {lockHours !== null && !LOCK_CHOICES.includes(lockHours) && <option value={lockHours}>{lockHours} hours before</option>}
              {LOCK_CHOICES.map((n) => <option key={n} value={n}>{n === 0 ? 'At the start' : `${n} hour${n === 1 ? '' : 's'} before`}</option>)}
            </select>
          )}
        </FormField>
      </Section>

      {!editing && (
        <Section title="Early access">
          <p className="muted small m0">Tier 1 and captains can sign up now. Passengers in other tiers wait. A sail starting before tier 3 opens is open to everyone at once.</p>
          <FormField label="Tier 2 can sign up (days after posting)">
            {(control) => <input {...control} type="number" inputMode="numeric" min={0} max={365} value={tier2Days}
              onChange={(e) => setTier2Days(Number(e.target.value))} />}
          </FormField>
          <FormField label="Tier 3 can sign up (days after posting)" hint="On or after the tier 2 day.">
            {(control) => <input {...control} type="number" inputMode="numeric" min={tier2Days} max={365} value={tier3Days}
              onChange={(e) => setTier3Days(Number(e.target.value))} />}
          </FormField>
        </Section>
      )}

      {!editing && (
        <Section title="Announce this sail">
          <ToggleSwitch checked={notify} onChange={(event) => setNotify(event.target.checked)}>{announceLabel}</ToggleSwitch>
          <p className="muted small m0">
            {notify ? 'Members who get new-sail alerts will receive an email.' : 'The sail will be posted without a new-sail email.'}
          </p>
        </Section>
      )}

      {error && <p className="error-text" role="alert">{error}</p>}
      <Button type="submit" busy={busy} disabled={passengerSeats < 0 || !start || (!editing && tier3Days < tier2Days)} className="captain-submit">
        {editing ? 'Save changes' : notify ? `Post sail and ${announceLabel.toLowerCase()}` : 'Post sail quietly'}
      </Button>
    </form>
  );
}

function SeatStepper({ label, hint, value, max, onChange }: {
  label: string;
  hint: string;
  value: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="captain-stepper">
      <div>
        <strong>{label}</strong>
        <p className="muted small m0">{hint}</p>
      </div>
      <div className="captain-stepper-buttons" role="group" aria-label={label}>
        <Button variant="secondary" aria-label={`Decrease ${label.toLowerCase()}`} disabled={value <= 0}
          onClick={() => onChange(value - 1)}>−</Button>
        <output aria-label={label}>{value}</output>
        <Button variant="secondary" aria-label={`Increase ${label.toLowerCase()}`} disabled={value >= max}
          onClick={() => onChange(value + 1)}>+</Button>
      </div>
    </div>
  );
}
