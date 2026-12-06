import { fmtDay, fmtTime } from '../lib/format';
import type { Forecast, Sail, Signup } from '../lib/types';
import { WeatherBadge } from '../components';
import { SeatStrip, StatusBadge } from '../ui/seating';

// Sail cards shared by the list and the calendar (#67).
export function SailEvent({ tag, description }: { tag: string | null; description?: string | null }) {
  if (!tag) return null;
  return <p className="sailing-event m0"><strong>{tag}{description ? ':' : ''}</strong>{description && ` ${description}`}</p>;
}

export function SailTicket({ sail, mine, crewing, forecast, description }: {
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
    <a href={`#/sail/${sail.id}`} className={`card sailing-ticket${cancelled ? ' is-cancelled' : ''}`}>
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
        {sail.location && <p className="muted small m0">{sail.location}</p>}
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

export function SailOccupancy({ sail, crewing, confirmed = false, onDark = false }: {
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
