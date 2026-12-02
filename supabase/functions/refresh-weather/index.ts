// Weather wrapper: pulls NOAA (api.weather.gov) gridpoint data for Monroe Harbor
// and caches a forecast + verdict for every upcoming sail in the next 7 days.
// Same NOAA source the marine-forecast MCP uses. Run on a schedule (see README).
import { createClient } from 'npm:@supabase/supabase-js@2';

const LAT = Number(Deno.env.get('HARBOR_LAT') ?? '41.8820');   // Monroe Harbor, Chicago
const LON = Number(Deno.env.get('HARBOR_LON') ?? '-87.6110');
const UA = Deno.env.get('NOAA_USER_AGENT') ?? 'sailing-signup (github.com/tomschenkjr/sailing-signup)';

// Thresholds (knots / feet)
const MOTORING_BELOW_KT = 8;
const BUMPY_WIND_OVER_KT = 15;
const BUMPY_WAVES_OVER_FT = 3;

type Series = { uom?: string; values: { validTime: string; value: number | null }[] };

async function getJson(url: string) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/geo+json' } });
  if (!r.ok) throw new Error(`${url} -> ${r.status}`);
  return r.json();
}

// "2026-06-01T18:00:00+00:00/PT3H" -> [startMs, endMs]
function parseValidTime(vt: string): [number, number] {
  const [startStr, dur] = vt.split('/');
  const start = Date.parse(startStr);
  const m = dur.match(/P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/);
  const hours = (Number(m?.[1] ?? 0) * 24) + Number(m?.[2] ?? 0) + Number(m?.[3] ?? 0) / 60;
  return [start, start + hours * 3600_000];
}

function valuesInWindow(s: Series | undefined, from: number, to: number): number[] {
  if (!s?.values) return [];
  return s.values
    .filter((v) => v.value !== null)
    .filter((v) => { const [a, b] = parseValidTime(v.validTime); return a < to && b > from; })
    .map((v) => v.value as number);
}

const toKt = (v: number, uom = '') => (uom.includes('km_h') ? v * 0.539957 : uom.includes('m_s') ? v * 1.94384 : v);
const toF = (v: number, uom = '') => (uom.includes('degC') ? v * 9 / 5 + 32 : v);
const toFt = (v: number, uom = '') => (uom.endsWith(':m') ? v * 3.28084 : v);
const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const max = (a: number[]) => (a.length ? Math.max(...a) : null);
const round1 = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);

export function verdictFor(windKt: number | null, waveFt: number | null) {
  const flags: string[] = [];
  if (windKt !== null && windKt < MOTORING_BELOW_KT) flags.push('likely motoring');
  if ((windKt !== null && windKt > BUMPY_WIND_OVER_KT) || (waveFt !== null && waveFt > BUMPY_WAVES_OVER_FT)) {
    flags.push('might be bumpy');
  }
  const verdict = windKt === null ? 'forecast pending' : flags.length ? flags.join(', ') : 'good sailing';
  return { flags, verdict };
}

Deno.serve(async (req) => {
  const secret = Deno.env.get('CRON_SECRET');
  if (secret && req.headers.get('x-cron-secret') !== secret) {
    return new Response('forbidden', { status: 403 });
  }
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  const now = new Date();
  const horizon = new Date(now.getTime() + 7 * 86400_000);
  const { data: sails, error } = await db.from('sails')
    .select('id, starts_at, ends_at')
    .eq('status', 'scheduled')
    .gte('ends_at', now.toISOString())
    .lte('starts_at', horizon.toISOString());
  if (error) return new Response(error.message, { status: 500 });
  if (!sails?.length) return Response.json({ updated: 0 });

  const point = await getJson(`https://api.weather.gov/points/${LAT},${LON}`);
  const grid = (await getJson(point.properties.forecastGridData)).properties;
  const hourly = (await getJson(point.properties.forecastHourly)).properties.periods as
    { startTime: string; endTime: string; shortForecast: string }[];

  const rows = sails.map((s) => {
    const from = Date.parse(s.starts_at);
    const to = Date.parse(s.ends_at);
    const temp = valuesInWindow(grid.temperature, from, to).map((v) => toF(v, grid.temperature?.uom));
    const wind = valuesInWindow(grid.windSpeed, from, to).map((v) => toKt(v, grid.windSpeed?.uom));
    const gust = valuesInWindow(grid.windGust, from, to).map((v) => toKt(v, grid.windGust?.uom));
    const wave = valuesInWindow(grid.waveHeight, from, to).map((v) => toFt(v, grid.waveHeight?.uom));
    const windKt = round1(avg(wind));
    const waveFt = round1(max(wave));
    const { flags, verdict } = verdictFor(windKt, waveFt);
    const period = hourly.find((p) => Date.parse(p.startTime) <= from && Date.parse(p.endTime) > from);
    return {
      sail_id: s.id,
      fetched_at: now.toISOString(),
      temp_f: round1(avg(temp)),
      wind_kt: windKt,
      gust_kt: round1(max(gust)),
      wave_ft: waveFt,
      short_forecast: period?.shortForecast ?? null,
      verdict,
      flags,
    };
  });

  const { error: upErr } = await db.from('forecasts').upsert(rows);
  if (upErr) return new Response(upErr.message, { status: 500 });
  return Response.json({ updated: rows.length });
});
