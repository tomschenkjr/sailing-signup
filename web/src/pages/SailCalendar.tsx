import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import { navigate } from '../lib/router';
import { fmtDay, fmtTime } from '../lib/format';
import type { Forecast, Sail, Signup } from '../lib/types';
import { ErrorNote, useLoader } from '../components';
import { Button } from '../ui/controls';
import { SailTicket } from './SailCards';
import type { Filter } from './SailList';

// #67: sails on a month calendar. Days are Chicago calendar days, kept as 'YYYY-MM-DD' keys.
const TZ = 'America/Chicago';
const keyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const dayKey = (d: Date | string) => keyFmt.format(new Date(d));
const asDate = (key: string) => new Date(`${key}T12:00:00Z`);
const addDays = (key: string, n: number) => {
  const d = asDate(key);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const longDay = (key: string) => asDate(key).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' });
const monthName = (ym: string) => asDate(`${ym}-01`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' });
const shiftMonth = (ym: string, n: number) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

type State = 'you' | 'open' | 'full' | 'past' | 'cancelled';

export default function SailCalendar({ month, filter }: { month?: string; filter: Filter }) {
  const { profile } = useSession();
  const today = dayKey(new Date());
  const ym = month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : today.slice(0, 7);
  const first = `${ym}-01`;
  const last = addDays(`${shiftMonth(ym, 1)}-01`, -1);

  const { data: loaded, error, setError } = useLoader(async () => {
    const now = new Date().toISOString();
    const [sails, upcoming, mine, crew, fc, ev] = await Promise.all([
      supabase.from('sail_summary').select('*')
        .gte('starts_at', `${addDays(first, -1)}T00:00:00Z`).lt('starts_at', `${addDays(last, 2)}T00:00:00Z`)
        .order('starts_at'),
      supabase.from('sail_summary').select('*').gte('ends_at', now).order('starts_at').limit(60),
      supabase.from('signups').select('*').eq('user_id', profile!.id),
      supabase.from('sail_captains').select('sail_id').eq('captain_id', profile!.id),
      supabase.from('forecasts').select('*'),
      supabase.from('event_types').select('name, description'),
    ]);
    if (sails.error) throw sails.error;
    return {
      ym,
      sails: ((sails.data ?? []) as Sail[]).filter((s) => dayKey(s.starts_at).startsWith(ym)),
      upcoming: (upcoming.data ?? []) as Sail[],
      mine: new Map(((mine.data ?? []) as Signup[]).map((s) => [s.sail_id, s])),
      crewing: new Set((crew.data ?? []).map((r: { sail_id: string }) => r.sail_id)),
      forecasts: new Map(((fc.data ?? []) as Forecast[]).map((f) => [f.sail_id, f])),
      eventInfo: new Map((ev.data ?? []).map((e: { name: string; description: string | null }) => [e.name, e.description])),
    };
  }, [profile?.id, ym]);
  const data = loaded?.ym === ym ? loaded : null;

  const [picked, setPicked] = useState<string | null>(null);
  const focusPick = useRef(false);
  const gridRef = useRef<HTMLTableElement>(null);

  const going = (s: Sail) => Boolean(data?.crewing.has(s.id) || data?.mine.get(s.id)?.status === 'confirmed');
  const matches = (s: Sail) => filter === 'events' ? Boolean(s.event_tag)
    : filter === 'mine' ? Boolean(data?.crewing.has(s.id) || data?.mine.has(s.id)) : true;
  const nowMs = Date.now();
  const stateOf = (s: Sail): State => {
    if (s.status === 'cancelled') return 'cancelled';
    if (new Date(s.ends_at).getTime() < nowMs) return 'past';
    if (going(s)) return 'you';
    return s.passenger_capacity - s.confirmed_count > 0 ? 'open' : 'full';
  };
  const phrase = (s: Sail) => {
    const st = stateOf(s);
    if (st === 'you') return data?.crewing.has(s.id) ? 'you’re captaining' : 'you’re aboard';
    if (data?.mine.get(s.id)?.status === 'waitlist' && st !== 'cancelled' && st !== 'past') return 'you’re on the waitlist';
    if (st === 'open') return `${s.passenger_capacity - s.confirmed_count} seats open`;
    return { full: 'full, waitlist only', past: going(s) ? 'past, you went' : 'past', cancelled: 'cancelled' }[st];
  };

  const shown = (data?.sails ?? []).filter(matches);
  const byDay = new Map<string, Sail[]>();
  for (const s of shown) {
    const k = dayKey(s.starts_at);
    byDay.set(k, [...(byDay.get(k) ?? []), s]);
  }
  const live = (k: string) => (byDay.get(k) ?? []).filter((s) => s.status !== 'cancelled');

  // Default day: the next day you're on a sail, else the next day with any sail, else today.
  const defaultDay = () => {
    const start = today >= first && today <= last ? today : first;
    const keys = [...byDay.keys()].filter((k) => k >= start && live(k).length > 0).sort();
    return keys.find((k) => live(k).some(going)) ?? keys[0] ?? start;
  };
  const sel = picked && picked.startsWith(ym) ? picked : defaultDay();

  useEffect(() => {
    if (!focusPick.current) return;
    focusPick.current = false;
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-day="${sel}"]`)?.focus();
  }, [sel]);

  const pick = (key: string) => {
    setPicked(key);
    if (!key.startsWith(ym)) navigate(`/sails/calendar/${key.slice(0, 7)}`);
  };

  const onKey = (e: KeyboardEvent<HTMLButtonElement>, key: string) => {
    const dow = asDate(key).getUTCDay();
    const moves: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -dow, End: 6 - dow };
    if (!(e.key in moves)) return;
    e.preventDefault();
    let next = addDays(key, moves[e.key]);
    if (next < first) next = first;
    if (next > last) next = last;
    focusPick.current = true;
    setPicked(next);
  };

  // Grid cells: blanks before the 1st and after the last day, in whole weeks.
  const lead = asDate(first).getUTCDay();
  const count = Number(last.slice(8));
  const cells: (string | null)[] = [
    ...Array<null>(lead).fill(null),
    ...Array.from({ length: count }, (_, i) => addDays(first, i)),
  ];
  while (cells.length % 7) cells.push(null);
  const weeks = Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));

  const monthLive = shown.filter((s) => s.status !== 'cancelled');
  const onCount = monthLive.filter(going).length;
  const daySails = byDay.get(sel) ?? [];
  const dayLive = live(sel);

  // Later sails (this month or beyond) for the empty-day link and "Coming up".
  const later = [...new Map([...(data?.sails ?? []), ...(data?.upcoming ?? [])].map((s) => [s.id, s])).values()]
    .filter((s) => matches(s) && s.status !== 'cancelled' && dayKey(s.starts_at) > sel && new Date(s.ends_at).getTime() >= nowMs)
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  const nextSail = later[0];

  const dayLabel = (key: string) => {
    const list = byDay.get(key) ?? [];
    return `${longDay(key)}: ${list.length
      ? list.map((s) => [s.title, s.event_tag, phrase(s)].filter(Boolean).join(', ')).join('; ')
      : 'no sails'}`;
  };
  const plural = (n: number) => `${n} sail${n === 1 ? '' : 's'}`;

  return (
    <div className="cal">
      <ErrorNote error={error} onClose={() => setError(null)} />
      <div className="cal-main">
        <div className="cal-monthbar">
          <button type="button" className="cal-nav" aria-label="Previous month"
            onClick={() => navigate(`/sails/calendar/${shiftMonth(ym, -1)}`)}>‹</button>
          <div className="cal-title">
            <h2 className="m0">{monthName(ym)}</h2>
            <p className="muted small m0">
              {data ? `${plural(monthLive.length)}${onCount ? ` · you’re on ${onCount}` : ''}` : 'Loading…'}
            </p>
          </div>
          <button type="button" className="cal-nav" aria-label="Next month"
            onClick={() => navigate(`/sails/calendar/${shiftMonth(ym, 1)}`)}>›</button>
          <Button variant="secondary" className="cal-today" onClick={() => pick(today)}>Today</Button>
        </div>

        <table className="cal-grid" role="grid" aria-label={monthName(ym)} ref={gridRef}>
          <thead>
            <tr>{WEEKDAYS.map((d) => <th key={d} scope="col" abbr={d}><span aria-hidden="true" className="cal-wd-short">{d[0]}</span><span aria-hidden="true" className="cal-wd-long">{d.slice(0, 3)}</span></th>)}</tr>
          </thead>
          <tbody>
            {weeks.map((week, w) => (
              <tr key={w}>
                {week.map((key, i) => {
                  if (!key) return <td key={i} className="cal-blank" aria-hidden="true" />;
                  const list = byDay.get(key) ?? [];
                  const isSel = key === sel;
                  const cls = ['cal-cell', isSel && 'is-selected', key === today && 'is-today', key < today && 'is-past',
                    list.length > 0 && 'has-sails'].filter(Boolean).join(' ');
                  return (
                    <td key={key} className={cls} aria-selected={isSel}>
                      <button type="button" className="cal-day" data-day={key} tabIndex={isSel ? 0 : -1}
                        aria-label={dayLabel(key)} aria-current={key === today ? 'date' : undefined}
                        onClick={() => pick(key)} onKeyDown={(e) => onKey(e, key)}>
                        <span className="cal-num">{Number(key.slice(8))}</span>
                        <span className="cal-dots" aria-hidden="true">
                          {list.filter((s) => s.status !== 'cancelled').slice(0, 3).map((s) => (
                            <span key={s.id} className={`cal-dot is-${stateOf(s)}`} />
                          ))}
                          {list.some((s) => s.event_tag && s.status !== 'cancelled') && <span className="cal-star">✦</span>}
                        </span>
                      </button>
                      {list.length > 0 && (
                        <ul className="cal-blocks">
                          {list.map((s) => (
                            <li key={s.id}>
                              <a href={`#/sail/${s.id}`} className={`cal-block is-${stateOf(s)}`}
                                aria-label={`${s.title}, ${fmtDay(s.starts_at)} ${fmtTime(s.starts_at)}${s.event_tag ? `, ${s.event_tag}` : ''}, ${phrase(s)}`}>
                                <strong>{s.event_tag && s.status !== 'cancelled' && <span className="cal-star">✦ </span>}{fmtTime(s.starts_at)}</strong>
                                <span>{s.title}</span>
                              </a>
                            </li>
                          ))}
                        </ul>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>

        <ul className="cal-key" aria-label="Calendar key">
          <li><span className="cal-dot is-you" aria-hidden="true" />You’re going</li>
          <li><span className="cal-dot is-open" aria-hidden="true" />Seats open</li>
          <li><span className="cal-dot is-full" aria-hidden="true" />Full or past</li>
          <li><span className="cal-star" aria-hidden="true">✦</span>Special event</li>
        </ul>
      </div>

      <aside className="cal-panel" aria-label="Selected day">
        <h2 className="m0 cal-day-head">{longDay(sel)}{dayLive.length > 0 && ` · ${plural(dayLive.length)}`}</h2>
        <p className="sr-only" aria-live="polite">
          {picked && data ? `${longDay(sel)}: ${dayLive.length ? daySails.map((s) => `${s.title}, ${phrase(s)}`).join('; ') : 'no sails'}` : ''}
        </p>
        {data && daySails.length > 0 && (
          <ul className="sailing-tickets">
            {daySails.map((s) => (
              <li key={s.id}>
                <SailTicket sail={s} mine={data.mine.get(s.id)} crewing={data.crewing.has(s.id)}
                  forecast={data.forecasts.get(s.id)} description={s.event_tag ? data.eventInfo.get(s.event_tag) : null} />
              </li>
            ))}
          </ul>
        )}
        {data && daySails.length === 0 && (
          <div className="card cal-empty">
            <p className="m0">No sails this day.</p>
            {nextSail && (
              <p className="muted small m0">
                {filter === 'mine' ? 'Your next' : 'Next'}:{' '}
                <a href={`#/sails/calendar/${dayKey(nextSail.starts_at).slice(0, 7)}`}
                  onClick={() => setPicked(dayKey(nextSail.starts_at))}>
                  {fmtDay(nextSail.starts_at)} · {nextSail.title}
                  {data.mine.get(nextSail.id)?.status === 'waitlist' ? ' (waitlist)' : ''}
                </a>
              </p>
            )}
          </div>
        )}
        {data && later.length > 0 && (
          <section className="card cal-coming">
            <h3 className="m0">Coming up</h3>
            <ul>
              {later.slice(0, 3).map((s) => {
                const open = s.passenger_capacity - s.confirmed_count;
                return (
                  <li key={s.id}>
                    <a href={`#/sail/${s.id}`}>
                      {fmtDay(s.starts_at)} · {s.title} · {going(s) ? 'you’re going' : open > 0 ? `${open} open` : 'full'}
                    </a>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </aside>
    </div>
  );
}
