import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { Forecast } from './lib/types';

export function WeatherBadge({ f }: { f?: Forecast | null }) {
  if (!f || f.wind_kt === null) return <span className="badge muted">Forecast within 7 days</span>;
  const cls = f.flags.includes('might be bumpy') ? 'warn' : f.flags.includes('likely motoring') ? 'calm' : 'good';
  return <span className={`badge ${cls}`}>{f.verdict}</span>;
}

export function WeatherPanel({ f }: { f?: Forecast | null }) {
  if (!f || f.wind_kt === null) {
    return <p className="muted small">The forecast appears here about a week before the sail.</p>;
  }
  return (
    <div className="weather">
      <div><strong>{f.temp_f !== null ? `${Math.round(f.temp_f)}°F` : '—'}</strong><span>Air</span></div>
      <div><strong>{f.wind_kt} kt</strong><span>Wind{f.gust_kt ? `, gusts ${Math.round(f.gust_kt)}` : ''}</span></div>
      <div><strong>{f.wave_ft !== null ? `${f.wave_ft} ft` : '—'}</strong><span>Waves</span></div>
      <div className="weather-verdict"><WeatherBadge f={f} />{f.short_forecast && <span className="small muted"> {f.short_forecast}</span>}</div>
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
