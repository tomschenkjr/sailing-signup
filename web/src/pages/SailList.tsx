import { useState } from 'react';
import { supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import { navigate } from '../lib/router';
import { fmtDay, fmtRange, fmtTime } from '../lib/format';
import type { Forecast, Sail, Signup } from '../lib/types';
import { ErrorNote, useLoader, WeatherBadge } from '../components';
import { Button, ToggleChip } from '../ui/controls';
import { SeatStrip, StatusBadge } from '../ui/seating';
import '../styles/passenger.css';

const filters = [
  ['all', 'All'],
  ['events', 'Special events'],
  ['mine', 'My sails'],
] as const;

type Filter = typeof filters[number][0];

export default function SailList() {
  const { profile, isCaptain } = useSession();
  const [showPast, setShowPast] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');

  const { data, error, setError } = useLoader(async () => {
    const now = new Date().toISOString();
    let q = supabase.from('sail_summary').select('*').order('starts_at', { ascending: !showPast });
    q = showPast ? q.lt('ends_at', now).limit(30) : q.gte('ends_at', now);
    const [sails, mine, crew, fc, ev] = await Promise.all([
      q,
      supabase.from('signups').select('*').eq('user_id', profile!.id),
      supabase.from('sail_captains').select('sail_id').eq('captain_id', profile!.id),
      supabase.from('forecasts').select('*'),
      supabase.from('event_types').select('name, description'),
    ]);
    if (sails.error) throw sails.error;
    return {
      sails: (sails.data ?? []) as Sail[],
      mine: new Map(((mine.data ?? []) as Signup[]).map((s) => [s.sail_id, s])),
      crewing: new Set((crew.data ?? []).map((r: { sail_id: string }) => r.sail_id)),
      forecasts: new Map(((fc.data ?? []) as Forecast[]).map((f) => [f.sail_id, f])),
      eventInfo: new Map((ev.data ?? []).map((e: { name: string; description: string | null }) => [e.name, e.description])),
    };
  }, [profile?.id, showPast]);

  const sails = data?.sails ?? [];
  const next = !showPast ? sails.find((sail) => sail.status !== 'cancelled'
    && (data?.mine.get(sail.id)?.status === 'confirmed' || data?.crewing.has(sail.id))) : undefined;
  const visible = sails.filter((sail) => {
    if (filter === 'events') return Boolean(sail.event_tag);
    if (filter === 'mine') return Boolean(data?.mine.has(sail.id) || data?.crewing.has(sail.id));
    return sail.id !== next?.id;
  });

  return (
    <div className="sailing-list stack">
      <ErrorNote error={error} onClose={() => setError(null)} />
      <div className="page-head">
        <h1 className="m0">{showPast ? 'Past sails' : 'Upcoming sails'}</h1>
        {isCaptain && <Button onClick={() => navigate('/new')}>+ Add sail</Button>}
      </div>

      {next && data && (
        <a href={`#/sail/${next.id}`} className="card sailing-next">
          <div className="row between wrap">
            <span className="sailing-next-label">Your next sail</span>
            <StatusBadge tone="good">{data.crewing.has(next.id) ? 'You’re captaining' : 'You’re aboard'}</StatusBadge>
          </div>
          <div>
            <h2>{next.title}</h2>
            <time dateTime={next.starts_at}>{fmtRange(next.starts_at, next.ends_at)}</time>
          </div>
          <SailEvent tag={next.event_tag} description={next.event_tag ? data.eventInfo.get(next.event_tag) : null} />
          <SailOccupancy sail={next} crewing={data.crewing.has(next.id)} confirmed={data.mine.get(next.id)?.status === 'confirmed'} onDark />
          <div className="row between wrap sailing-next-footer">
            <WeatherBadge startsAt={next.starts_at} f={data.forecasts.get(next.id)} />
            <span>Details →</span>
          </div>
        </a>
      )}

      {data && sails.length > 0 && (
        <div className="chips" role="group" aria-label="Filter sails">
          {filters.map(([key, label]) => (
            <ToggleChip key={key} selected={filter === key} onClick={() => setFilter(key)}>{label}</ToggleChip>
          ))}
        </div>
      )}

      {data && sails.length === 0 && (
        <p className="card muted">{showPast ? 'No past sails yet.' : 'No sails posted yet. You’ll get an email when one is added.'}</p>
      )}
      {data && sails.length > 0 && visible.length === 0 && (
        <p className="card muted">{filter === 'all' ? 'No other upcoming sails.' : 'No sails match this filter.'}</p>
      )}

      {data && visible.length > 0 && (
        <>
          <ul className="sailing-tickets" aria-label={showPast ? 'Past sails' : 'Upcoming sails'}>
            {visible.map((sail) => (
              <li key={sail.id}>
                <SailTicket sail={sail} mine={data.mine.get(sail.id)} crewing={data.crewing.has(sail.id)}
                  forecast={data.forecasts.get(sail.id)} description={sail.event_tag ? data.eventInfo.get(sail.event_tag) : null} />
              </li>
            ))}
          </ul>
          <ul className="sailing-legend" aria-label="Seat legend">
            <li><span className="sailing-key-captain" aria-hidden="true" />Captains</li>
            <li><span className="sailing-key-passenger" aria-hidden="true" />Passengers and guests</li>
            <li><span className="sailing-key-you" aria-hidden="true">✓</span>Your seat</li>
            <li><span className="sailing-key-vacant" aria-hidden="true" />Unoccupied seats</li>
          </ul>
        </>
      )}

      <Button variant="ghost" className="sailing-past" onClick={() => { setShowPast(!showPast); setFilter('all'); }}>
        {showPast ? '← Back to upcoming sails' : 'Show past sails'}
      </Button>
    </div>
  );
}

function SailEvent({ tag, description }: { tag: string | null; description?: string | null }) {
  if (!tag) return null;
  return <p className="sailing-event m0"><strong>{tag}{description ? ':' : ''}</strong>{description && ` ${description}`}</p>;
}

function SailTicket({ sail, mine, crewing, forecast, description }: {
  sail: Sail;
  mine?: Signup;
  crewing: boolean;
  forecast?: Forecast;
  description?: string | null;
}) {
  const date = new Date(sail.starts_at);
  const tz = { timeZone: 'America/Chicago' };
  const cancelled = sail.status === 'cancelled';
  const open = Math.max(0, sail.passenger_capacity - sail.confirmed_count);

  return (
    <a href={`#/sail/${sail.id}`} className="card sailing-ticket">
      <div className="sailing-ticket-date" aria-hidden="true">
        <span>{fmtDay(sail.starts_at).split(',')[0]}</span>
        <strong>{date.toLocaleDateString('en-US', { ...tz, day: 'numeric' })}</strong>
        <span>{date.toLocaleDateString('en-US', { ...tz, month: 'short' })}</span>
      </div>
      <div className="sailing-ticket-body">
        <div className="row between wrap">
          <h2 className="m0">{sail.title}</h2>
          {cancelled ? <StatusBadge tone="warn">Cancelled</StatusBadge>
            : crewing ? <StatusBadge tone="good">You’re captaining</StatusBadge>
            : mine?.status === 'confirmed' ? <StatusBadge tone="good">You’re aboard</StatusBadge>
            : mine?.status === 'waitlist' && <StatusBadge tone="calm">Waitlist</StatusBadge>}
        </div>
        <time className="muted small" dateTime={sail.starts_at}>
          <span className="sr-only">{fmtDay(sail.starts_at)} · </span>{fmtTime(sail.starts_at)}–{fmtTime(sail.ends_at)}
        </time>
        <SailEvent tag={sail.event_tag} description={description} />
        {!cancelled && (
          <SailOccupancy sail={sail} crewing={crewing} confirmed={mine?.status === 'confirmed'} />
        )}
        {!cancelled && (
          <div className="row between wrap sailing-ticket-footer">
            <span className={open > 0 ? 'sailing-ticket-open' : 'sailing-ticket-full'}>
              {open > 0 ? `${open} of ${sail.passenger_capacity} seats open` : `Full · ${sail.waitlist_count} waiting`}
              {open > 0 && sail.guest_limit > 0 && <span className="muted"> · up to {sail.guest_limit} guest{sail.guest_limit === 1 ? '' : 's'}</span>}
            </span>
            <WeatherBadge startsAt={sail.starts_at} f={forecast} />
          </div>
        )}
      </div>
    </a>
  );
}

function SailOccupancy({ sail, crewing, confirmed = false, onDark = false }: {
  sail: Sail;
  crewing: boolean;
  confirmed?: boolean;
  onDark?: boolean;
}) {
  const seats = [
    ...Array.from({ length: sail.captain_count }, (_, index) => ({ kind: 'captain' as const, you: crewing && index === 0 })),
    ...Array.from({ length: sail.confirmed_count }, (_, index) => ({ kind: 'passenger' as const, you: confirmed && index === 0 })),
  ];
  return (
    <div className="sailing-occupancy">
      <span className="sr-only">{sail.captain_count + sail.confirmed_count} of 12 seats occupied</span>
      <div aria-hidden="true"><SeatStrip seats={seats} onDark={onDark} /></div>
    </div>
  );
}
