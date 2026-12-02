import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { Forecast } from './lib/types';
import { fmtStamp } from './lib/format';

/** Conditions are only shown within a day of the sail; marine forecasts change too much before that. */
const WINDOW_MS = 24 * 3600_000;
const inWindow = (startsAt: string) => new Date(startsAt).getTime() - Date.now() <= WINDOW_MS;
const usable = (startsAt: string, f?: Forecast | null) =>
  inWindow(startsAt) && f && Date.now() - new Date(f.fetched_at).getTime() < 6 * 3600_000 ? f : null;

export function WeatherBadge({ startsAt, f }: { startsAt: string; f?: Forecast | null }) {
  if (!inWindow(startsAt)) return <span className="badge muted">Weather: check day before</span>;
  const cur = usable(startsAt, f);
  if (!cur) return <span className="badge muted">Weather coming soon</span>;
  const cls = cur.flags.includes('might be bumpy') ? 'warn' : cur.flags.includes('likely motoring') ? 'calm' : 'good';
  return <span className={`badge ${cls}`}>{cur.verdict}</span>;
}

export function WeatherPanel({ startsAt, f }: { startsAt: string; f?: Forecast | null }) {
  if (!inWindow(startsAt)) {
    return <p className="muted small">Lake conditions change too much to call early. Check back within a day of the sail
      for wind, waves and whether it looks like good sailing or motoring.</p>;
  }
  const cur = usable(startsAt, f);
  if (!cur) return <p className="muted small">Conditions will show up here shortly.</p>;
  return (
    <div className="stack-s">
      {cur.alerts && <div className="error"><span>⚠️ {cur.alerts}</span></div>}
      <div className="row wrap gap-s"><WeatherBadge startsAt={startsAt} f={cur} />
        {cur.short_forecast && <span className="small">{cur.short_forecast}</span>}</div>
      <div className="weather">
        <div><strong>{cur.temp_f !== null ? `${Math.round(cur.temp_f)}°F` : '—'}</strong><span>Air</span></div>
        <div><strong>{cur.wind_text ?? '—'}</strong><span>Wind{cur.gust_kt ? `, gusts ${cur.gust_kt} kt` : ''}</span></div>
        <div><strong>{cur.waves_text ?? '—'}</strong><span>Waves</span></div>
      </div>
      <p className="muted small">Nearshore marine forecast + hourly weather for Monroe Harbor · updated {fmtStamp(cur.fetched_at)}</p>
    </div>
  );
}

export function ErrorNote({ error, onClose }: { error: string | null; onClose: () => void }) {
  if (!error) return null;
  return <div className="error" role="alert"><span>{error}</span><button className="link" onClick={onClose}>Dismiss</button></div>;
}

/** Load data, expose reload, and wrap actions so errors show in one place. */
export function useLoader<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reload = useCallback(() => load().then(setData).catch((e) => setError(e.message)), deps);
  useEffect(() => { reload(); }, [reload]);
  const act = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); await reload(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }, [reload]);
  return { data, error, setError, busy, reload, act };
}

export function Section({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="card">
      <div className="section-head"><h3>{title}</h3>{right}</div>
      {children}
    </section>
  );
}
