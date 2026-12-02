// Pure logic: turn a get_sailing_conditions result into the app's forecast row.
// No imports so it can be tested with plain Node.

export const MOTORING_BELOW_KT = 8;
export const BUMPY_WIND_OVER_KT = 15;
export const BUMPY_WAVES_OVER_FT = 3;

interface Range { min?: number | null; max?: number | null; text?: string | null }
export interface SailingConditions {
  headline?: string;
  risk_level?: string;
  alerts_first?: { alerts?: unknown[]; message?: string };
  marine_forecast_baseline?: { wind_kt?: Range; waves_ft?: Range };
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

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function toForecast(c: SailingConditions) {
  const wind = c.marine_forecast_baseline?.wind_kt ?? {};
  const waves = c.marine_forecast_baseline?.waves_ft ?? {};
  const windMin = num(wind.min), windMax = num(wind.max), waveMax = num(waves.max);
  const { flags, verdict } = verdictFor(windMin, windMax, waveMax);
  const alerts = c.alerts_first?.alerts?.length ? c.alerts_first.message ?? 'Active marine alert' : null;
  return {
    wind_kt: windMax,
    wave_ft: waveMax,
    wind_text: wind.text ?? null,
    waves_text: waves.text ?? null,
    short_forecast: c.headline ?? null,
    risk_level: c.risk_level ?? null,
    alerts,
    flags,
    verdict,
  };
}
