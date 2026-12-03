import { useState } from 'react';
import { supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import { navigate } from '../lib/router';
import { fmtDay, fmtTime } from '../lib/format';
import type { Forecast, Sail, Signup } from '../lib/types';
import { ErrorNote, useLoader, WeatherBadge } from '../components';

export default function SailList() {
  const { profile, isCaptain } = useSession();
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

  return (
    <div className="stack">
      <div className="page-head">
        <h2>{showPast ? 'Past sails' : 'Upcoming sails'}</h2>
        {isCaptain && <button className="primary" onClick={() => navigate('/new')}>+ Add sail</button>}
      </div>
      <ErrorNote error={error} onClose={() => setError(null)} />

      {data && data.sails.length === 0 && (
        <div className="card muted">{showPast ? 'No past sails yet.' : 'No sails posted yet. You’ll get an email when one is added.'}</div>
      )}

      {data?.sails.map((s) => {
        const mine = data.mine.get(s.id);
        const crewing = data.crewing.has(s.id);
        const open = Math.max(0, s.passenger_capacity - s.confirmed_count);
        const cancelled = s.status === 'cancelled';
        return (
          <a key={s.id} href={`#/sail/${s.id}`} className={`card sail-card ${cancelled ? 'cancelled' : ''}`}>
            <div className="date-block">
              <span className="dow">{fmtDay(s.starts_at).split(',')[0]}</span>
              <span className="dom">{new Date(s.starts_at).toLocaleDateString('en-US', { timeZone: 'America/Chicago', day: 'numeric' })}</span>
              <span className="mon">{new Date(s.starts_at).toLocaleDateString('en-US', { timeZone: 'America/Chicago', month: 'short' })}</span>
            </div>
            <div className="sail-main">
              <div className="row wrap gap-s">
                <strong>{s.title}</strong>
                {s.event_tag && <span className="badge event">{s.event_tag}</span>}
                {cancelled && <span className="badge warn">Cancelled</span>}
              </div>
              {s.event_tag && data.eventInfo.get(s.event_tag) && <div className="small event-desc">{data.eventInfo.get(s.event_tag)}</div>}
              <div className="muted small">{fmtTime(s.starts_at)}–{fmtTime(s.ends_at)}</div>
              <div className="row wrap gap-s small">
                {!cancelled && <span>{open > 0 ? `${open} of ${s.passenger_capacity} seats open` : `Full · ${s.waitlist_count} waiting`}</span>}
                {!cancelled && <WeatherBadge startsAt={s.starts_at} f={data.forecasts.get(s.id)} />}
              </div>
            </div>
            <div className="sail-status">
              {crewing && <span className="badge good">Captain</span>}
              {mine?.status === 'confirmed' && <span className="badge good">You’re on</span>}
              {mine?.status === 'waitlist' && <span className="badge calm">Waitlist</span>}
            </div>
          </a>
        );
      })}

      <button className="link" onClick={() => setShowPast(!showPast)}>
        {showPast ? '← Back to upcoming sails' : 'Show past sails'}
      </button>
    </div>
  );
}
