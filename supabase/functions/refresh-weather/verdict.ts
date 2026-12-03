// Pure logic (no imports, testable with plain Node):
//  - parse the NWS nearshore text product returned by marine-mcp get_nearshore_forecast
//  - combine it with weather-mcp get_hourly_forecast for a sail's time window
//  - label the sail: likely motoring / might be bumpy / good sailing

export const MOTORING_BELOW_KT = 8;
export const BUMPY_WIND_OVER_KT = 15;
export const BUMPY_WAVES_OVER_FT = 3;

export interface Period {
  name: string;
  start: number;          // epoch ms
  end: number;            // epoch ms
  text: string;
  windMin: number | null;
  windMax: number | null;
  gust: number | null;
  waveMin: number | null;
  waveMax: number | null;
}

export interface HourlyForecast {
  hours: { time: string; temperature_f: number | null; short_forecast?: string; probability_of_precipitation?: number | null }[];
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

// Wall-clock helpers: a Date whose UTC fields hold local (Chicago) wall time.
const wall = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(Date.UTC(y, mo, d, h, mi));

/** Parse "833 PM CST Tue Dec 1 2026" -> { issuedWall, offsetHours } */
function parseIssued(raw: string) {
  const m = raw.match(/\b(\d{1,4})\s+(AM|PM)\s+(C[SD]T)\s+\w{3}\s+(\w{3})\s+(\d{1,2})\s+(\d{4})/i);
  if (!m) return null;
  const hhmm = m[1].padStart(3, '0');
  let hour = Number(hhmm.slice(0, -2)) % 12;
  const minute = Number(hhmm.slice(-2));
  if (m[2].toUpperCase() === 'PM') hour += 12;
  const month = MONTHS.indexOf(m[4].toUpperCase());
  const offsetHours = m[3].toUpperCase() === 'CDT' ? -5 : -6;
  return { issuedWall: wall(Number(m[6]), month, Number(m[5]), hour, minute), offsetHours };
}

const nums = (s: string) => [...s.matchAll(/(\d+(?:\.\d+)?)/g)].map((x) => Number(x[1]));

function parseRange(sentences: string[]): [number | null, number | null] {
  let lo: number | null = null, hi: number | null = null;
  for (const s of sentences) {
    const n = nums(s);
    if (!n.length) continue;
    const sMin = /or less|up to|less than/i.test(s) ? 0 : Math.min(...n);
    const sMax = Math.max(...n);
    lo = lo === null ? sMin : Math.min(lo, sMin);
    hi = hi === null ? sMax : Math.max(hi, sMax);
  }
  return [lo, hi];
}

export function parseWindWaves(text: string) {
  const flat = text.replace(/\s+/g, ' ');
  const sentences = flat.split(/\.\s*/);
  const gusts = [...flat.matchAll(/gusts? (?:up )?to (\d+) kt/gi)].map((g) => Number(g[1]));
  const wind = sentences
    .filter((s) => /\bkt\b/i.test(s) && /wind|calm/i.test(s))
    .map((s) => s.replace(/,?\s*with gusts? (?:up )?to \d+ kt/gi, '').replace(/gusts? (?:up )?to \d+ kt/gi, ''));
  const waves = sentences
    .filter((s) => /^waves/i.test(s.trim()))
    .map((s) => s.replace(/,?\s*occasionally (?:to )?\d+ ft/gi, ''));
  const [windMin, windMax] = parseRange(wind);
  const [waveMin, waveMax] = parseRange(waves);
  return { windMin, windMax, gust: gusts.length ? Math.max(...gusts) : null, waveMin, waveMax };
}

/** Split the nearshore product into time-stamped periods (".TONIGHT...", ".WEDNESDAY...", ...). */
export function parseNearshore(raw: string): Period[] {
  const issued = parseIssued(raw);
  if (!issued) return [];
  const { issuedWall, offsetHours } = issued;
  const toEpoch = (w: Date) => w.getTime() - offsetHours * 3600_000;

  const body = raw.replace(/\r/g, '');
  const re = /^\.([A-Z][A-Z ]+?)\.\.\.([\s\S]*?)(?=^\.[A-Z][A-Z ]+?\.\.\.|^\$\$|(?![\s\S]))/gm;
  const periods: Period[] = [];
  let cursor = issuedWall;
  for (const m of body.matchAll(re)) {
    const name = m[1].trim();
    const night = /NIGHT/.test(name);
    const y = cursor.getUTCFullYear(), mo = cursor.getUTCMonth(), d = cursor.getUTCDate(), h = cursor.getUTCHours();
    const end = night
      ? (h < 6 ? wall(y, mo, d, 6) : wall(y, mo, d + 1, 6))
      : (h < 18 ? wall(y, mo, d, 18) : wall(y, mo, d + 1, 18));
    const text = m[2].replace(/\s+/g, ' ').trim();
    periods.push({ name, start: toEpoch(cursor), end: toEpoch(end), text, ...parseWindWaves(text) });
    cursor = end;
  }
  return periods;
}

export function verdictFor(windMin: number | null, windMax: number | null, waveMax: number | null) {
  const flags: string[] = [];
  const windMid = windMin !== null && windMax !== null ? (windMin + windMax) / 2 : windMax ?? windMin;
  if (windMid !== null && windMid < MOTORING_BELOW_KT) flags.push('likely motoring');
  if ((windMax !== null && windMax > BUMPY_WIND_OVER_KT) || (waveMax !== null && waveMax > BUMPY_WAVES_OVER_FT)) {
    flags.push('might be bumpy');
  }
  const verdict = windMid === null && waveMax === null ? 'conditions unavailable'
    : flags.length ? flags.join(', ') : 'good sailing';
  return { flags, verdict };
}

const minOf = (a: (number | null)[]) => { const v = a.filter((x): x is number => x !== null); return v.length ? Math.min(...v) : null; };
const maxOf = (a: (number | null)[]) => { const v = a.filter((x): x is number => x !== null); return v.length ? Math.max(...v) : null; };

/** "1–3 ft", "2 ft", "up to 2 ft" (low end unknown or zero), or null. */
export function wavesText(min: number | null, max: number | null) {
  if (max === null) return null;
  if (min === null || min === 0) return `up to ${max} ft`;
  return min === max ? `${max} ft` : `${min}–${max} ft`;
}

/** Build the forecast row for one sail window. */
export function forecastFor(
  window: { start: number; end: number },
  periods: Period[],
  hourly: HourlyForecast | null,
  alerts: string[],
) {
  const overlap = periods.filter((p) => p.start < window.end && p.end > window.start);
  const windMin = minOf(overlap.map((p) => p.windMin));
  const windMax = maxOf(overlap.map((p) => p.windMax));
  const waveMax = maxOf(overlap.map((p) => p.waveMax));
  const waveMin = minOf(overlap.map((p) => p.waveMin));
  const { flags, verdict } = overlap.length ? verdictFor(windMin, windMax, waveMax) : { flags: [], verdict: 'conditions unavailable' };

  const hours = (hourly?.hours ?? []).filter((h) => {
    const t = Date.parse(h.time);
    return t >= window.start - 30 * 60_000 && t < window.end;
  });
  const temps = hours.map((h) => h.temperature_f).filter((t): t is number => typeof t === 'number');
  const rain = maxOf(hours.map((h) => h.probability_of_precipitation ?? null));
  const sky = hours[0]?.short_forecast ?? null;

  return {
    temp_f: temps.length ? Math.round(temps.reduce((a, b) => a + b, 0) / temps.length) : null,
    wind_kt: windMax,
    gust_kt: maxOf(overlap.map((p) => p.gust)),
    wave_ft: waveMax,
    wave_min_ft: waveMin,
    wind_text: windMin !== null && windMax !== null ? (windMin === windMax ? `${windMax} kt` : `${windMin}–${windMax} kt`) : null,
    waves_text: wavesText(waveMin, waveMax),
    short_forecast: [sky, rain ? `${rain}% chance of rain` : null].filter(Boolean).join(', ') || null,
    alerts: alerts.length ? alerts.join('; ') : null,
    risk_level: null,
    flags,
    verdict,
  };
}
