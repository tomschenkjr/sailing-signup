import { useState } from 'react';
import { supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import { navigate } from '../lib/router';
import { fmtRange } from '../lib/format';
import type { Forecast, Sail, Signup } from '../lib/types';
import { ErrorNote, SetupBanner, useLoader, WeatherBadge } from '../components';
import { Button, ToggleChip } from '../ui/controls';
import { StatusBadge } from '../ui/seating';
import { SailEvent, SailOccupancy, SailTicket } from './SailCards';
import SailCalendar from './SailCalendar';
import '../styles/passenger.css';
import '../styles/calendar.css';

const filters = [
  ['all', 'All'],
  ['events', 'Special events'],
  ['mine', 'My sails'],
] as const;

export type Filter = typeof filters[number][0];
export type SailsView = 'list' | 'calendar';

// #67: the List / Calendar choice is remembered per device.
const VIEW_KEY = 'sails-view';
export function savedView(): SailsView {
  try { return localStorage.getItem(VIEW_KEY) === 'calendar' ? 'calendar' : 'list'; } catch { return 'list'; }
}
function saveView(view: SailsView) {
  try { localStorage.setItem(VIEW_KEY, view); } catch { /* private mode: not remembered */ }
}

/** The Sails tab: `#/sails` (list) or `#/sails/calendar[/YYYY-MM]`; `#/` uses the saved view. */
export default function SailList({ view = savedView(), month }: { view?: SailsView; month?: string }) {
  const { isCaptain } = useSession();
  const [filter, setFilter] = useState<Filter>('all');

  const show = (next: SailsView) => {
    saveView(next);
    navigate(next === 'calendar' ? '/sails/calendar' : '/sails');
  };

  return (
    <div className={`sailing-list stack sails-${view}`}>
      <SetupBanner />
      <div className="sails-head">
        <h1 className="m0">Sails</h1>
        <div className="chips sails-filters" role="group" aria-label="Filter sails">
          {filters.map(([key, label]) => (
            <ToggleChip key={key} selected={filter === key} onClick={() => setFilter(key)}>{label}</ToggleChip>
          ))}
        </div>
        <div className="sails-switch" role="group" aria-label="View sails as">
          <button type="button" aria-pressed={view === 'list'} onClick={() => show('list')}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M8 6h13M8 12h13M8 18h13" /><circle cx="3.5" cy="6" r="1" /><circle cx="3.5" cy="12" r="1" /><circle cx="3.5" cy="18" r="1" />
            </svg>List
          </button>
          <button type="button" aria-pressed={view === 'calendar'} onClick={() => show('calendar')}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" />
            </svg>Calendar
          </button>
        </div>
        {isCaptain && <Button className="sails-add" onClick={() => navigate('/new')}>+ Add sail</Button>}
      </div>
      {view === 'calendar' ? <SailCalendar month={month} filter={filter} /> : <SailListView filter={filter} setFilter={setFilter} />}
    </div>
  );
}

function SailListView({ filter, setFilter }: { filter: Filter; setFilter: (f: Filter) => void }) {
  const { profile } = useSession();
  const [showPast, setShowPast] = useState(false);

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
    <>
      <ErrorNote error={error} onClose={() => setError(null)} />
      {showPast && <h2 className="m0 sails-subhead">Past sails</h2>}

      {next && data && (
        <a href={`#/sail/${next.id}`} className="card sailing-next">
          <div className="row between wrap">
            <span className="sailing-next-label">Your next sail</span>
            <StatusBadge tone="good">{data.crewing.has(next.id) ? 'You’re captaining' : 'You’re aboard'}</StatusBadge>
          </div>
          <div>
            <h2>{next.title}</h2>
            <time dateTime={next.starts_at}>{fmtRange(next.starts_at, next.ends_at)}</time>
            {next.location && <p className="small m0">{next.location}</p>}
          </div>
          <SailEvent tag={next.event_tag} description={next.event_tag ? data.eventInfo.get(next.event_tag) : null} />
          <SailOccupancy sail={next} crewing={data.crewing.has(next.id)} confirmed={data.mine.get(next.id)?.status === 'confirmed'} onDark />
          <div className="row between wrap sailing-next-footer">
            <WeatherBadge startsAt={next.starts_at} f={data.forecasts.get(next.id)} />
            <span>Details →</span>
          </div>
        </a>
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
    </>
  );
}
