import assert from 'node:assert/strict';
import { toForecast, verdictFor } from '../../supabase/functions/refresh-weather/verdict.ts';

const sample = (wind, waves, alerts = []) => ({
  headline: 'Low risk sailing conditions', risk_level: 'low',
  alerts_first: { alerts, message: alerts.length ? 'Small Craft Advisory' : 'No active marine alerts.' },
  marine_forecast_baseline: {
    wind_kt: { min: wind[0], max: wind[1], text: `winds ${wind[0]} to ${wind[1]} kt` },
    waves_ft: { min: waves[0], max: waves[1], text: `Waves ${waves[0]} to ${waves[1]} ft` },
  },
});

assert.equal(toForecast(sample([10, 15], [1, 3])).verdict, 'good sailing');
assert.deepEqual(toForecast(sample([5, 10], [0, 1])).flags, ['likely motoring']);   // mid 7.5 kt
assert.deepEqual(toForecast(sample([15, 20], [2, 4])).flags, ['might be bumpy']);
assert.deepEqual(toForecast(sample([10, 15], [3, 5])).flags, ['might be bumpy']);  // waves over 3
assert.deepEqual(toForecast(sample([0, 5], [3, 5])).flags, ['likely motoring', 'might be bumpy']);
assert.equal(toForecast(sample([10, 15], [1, 2], [{}])).alerts, 'Small Craft Advisory');
assert.equal(toForecast({}).verdict, 'conditions unavailable');
assert.equal(verdictFor(8, 8, 1).verdict, 'good sailing');                          // exactly 8 isn't motoring
console.log('weather verdict tests passed');
