import assert from 'node:assert/strict';
import { forecastFor, parseNearshore, parseWindWaves, verdictFor, wavesText } from '../../supabase/functions/refresh-weather/verdict.ts';

// Real product returned by marine-mcp get_nearshore_forecast (Dec 1, 2026).
const raw = `Expires:202612021015;;285230
FZUS53 KLOT 020233
NSHLOT

Nearshore Marine Forecast
National Weather Service Chicago/Romeoville IL
833 PM CST Tue Dec 1 2026

For waters within five nautical miles of shore on Lake Michigan

LMZ740>745-021015-
Winthrop Harbor to Wilmette Harbor IL-
Wilmette Harbor to Northerly Island IL-
833 PM CST Tue Dec 1 2026

.REST OF TONIGHT...South winds 10 to 15 kt. Partly to mostly
cloudy. Waves 1 to 3 ft.
.WEDNESDAY...South winds 10 to 15 kt. Mostly cloudy. Waves 1 to
2 ft.
.WEDNESDAY NIGHT...South winds 10 to 15 kt becoming southwest.
Mostly cloudy. Waves 1 to 3 ft.
.THURSDAY...Southwest winds 10 to 15 kt becoming south in the
afternoon. Mostly cloudy. Waves 1 to 2 ft.

$$
KJB`;

const periods = parseNearshore(raw);
assert.deepEqual(periods.map((p) => p.name), ['REST OF TONIGHT', 'WEDNESDAY', 'WEDNESDAY NIGHT', 'THURSDAY']);
// Rest of tonight: 8:33 PM CST Dec 1 -> 6 AM Dec 2 (CST = UTC-6)
assert.equal(new Date(periods[0].start).toISOString(), '2026-12-02T02:33:00.000Z');
assert.equal(new Date(periods[0].end).toISOString(), '2026-12-02T12:00:00.000Z');
assert.equal(new Date(periods[1].end).toISOString(), '2026-12-03T00:00:00.000Z');   // Wed 6 PM
assert.equal(new Date(periods[3].start).toISOString(), '2026-12-03T12:00:00.000Z'); // Thu 6 AM
assert.deepEqual([periods[1].windMin, periods[1].windMax, periods[1].waveMax], [10, 15, 2]);

// Wednesday 2–5 PM sail
const sail = { start: Date.parse('2026-12-02T14:00:00-06:00'), end: Date.parse('2026-12-02T17:00:00-06:00') };
const hourly = { hours: [
  { time: '2026-12-02T14:00:00-06:00', temperature_f: 52, short_forecast: 'Partly Sunny', probability_of_precipitation: 0 },
  { time: '2026-12-02T15:00:00-06:00', temperature_f: 52, short_forecast: 'Partly Sunny', probability_of_precipitation: 0 },
  { time: '2026-12-02T16:00:00-06:00', temperature_f: 51, short_forecast: 'Partly Sunny', probability_of_precipitation: 10 },
  { time: '2026-12-02T18:00:00-06:00', temperature_f: 40, short_forecast: 'Cloudy', probability_of_precipitation: 90 },
] };
const f = forecastFor(sail, periods, hourly, []);
assert.equal(f.verdict, 'good sailing');
assert.equal(f.temp_f, 52);
assert.equal(f.wind_text, '10–15 kt');
assert.equal(f.short_forecast, 'Partly Sunny, 10% chance of rain');
assert.equal(f.waves_text, '1–2 ft');            // #25 range from "Waves 1 to 2 ft"
assert.equal(f.wave_min_ft, 1);

// Evening sail spanning two periods takes the worst waves (3 ft) — still not over 3
const evening = forecastFor({ start: Date.parse('2026-12-02T17:00:00-06:00'), end: Date.parse('2026-12-02T20:00:00-06:00') }, periods, null, ['Small Craft Advisory']);
assert.equal(evening.wave_ft, 3);
assert.equal(evening.waves_text, '1–3 ft');      // #25 "Waves 1 to 3 ft" -> "1–3 ft"
assert.equal(evening.alerts, 'Small Craft Advisory');

// Phrasing variants
assert.deepEqual(parseWindWaves('Northeast winds 15 to 25 kt with gusts to 30 kt. Waves 4 to 6 ft occasionally to 8 ft.'),
  { windMin: 15, windMax: 25, gust: 30, waveMin: 4, waveMax: 6 });
assert.deepEqual(parseWindWaves('Variable winds 10 kt or less. Waves 1 ft or less.'),
  { windMin: 0, windMax: 10, gust: null, waveMin: 0, waveMax: 1 });

assert.deepEqual(verdictFor(0, 10, 1).flags, ['likely motoring']);
assert.deepEqual(verdictFor(15, 25, 6).flags, ['might be bumpy']);
assert.deepEqual(verdictFor(10, 15, 4).flags, ['might be bumpy']);
assert.equal(verdictFor(8, 8, 1).verdict, 'good sailing');
assert.equal(forecastFor(sail, [], null, []).verdict, 'conditions unavailable');
// #25 wording
assert.equal(wavesText(0, 2), 'up to 2 ft');     // "Waves 2 ft or less"
assert.equal(wavesText(null, 2), 'up to 2 ft');
assert.equal(wavesText(2, 2), '2 ft');
assert.equal(wavesText(null, null), null);
assert.equal(forecastFor(sail, parseNearshore(raw.replace(/Waves 1 to\n2 ft/, 'Waves 2 ft or less')), null, []).waves_text, 'up to 2 ft');
console.log('weather tests passed');
