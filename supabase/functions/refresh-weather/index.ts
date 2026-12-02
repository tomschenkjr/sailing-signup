// Weather for sails starting within 24 hours, via Tom's own MCP servers only:
//   marine-mcp  -> get_nearshore_forecast (wind/waves by period), get_marine_alerts
//   weather-mcp -> get_hourly_forecast (air temp, sky, rain chance)
// No direct calls to NOAA or any other data source.
//
// Env: MARINE_MCP_URL, WEATHER_MCP_URL (default to the tomschenkjr.net /sse endpoints),
//      MARINE_MCP_TOKEN, WEATHER_MCP_TOKEN (optional bearer tokens), CRON_SECRET,
//      plus Supabase's built-in SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { Client } from 'npm:@modelcontextprotocol/sdk@1/client/index.js';
import { SSEClientTransport } from 'npm:@modelcontextprotocol/sdk@1/client/sse.js';
import { StreamableHTTPClientTransport } from 'npm:@modelcontextprotocol/sdk@1/client/streamableHttp.js';
import { forecastFor, parseNearshore, type HourlyForecast } from './verdict.ts';

const WINDOW_HOURS = 24;
const HARBOR = { latitude: 41.8827, longitude: -87.6233 };   // Monroe Harbor
const ZONE = 'LMZ741';                                         // Wilmette Harbor to Northerly Island

async function withMcp<T>(urlEnv: string, fallback: string, tokenEnv: string, fn: (c: Client) => Promise<T>): Promise<T> {
  const url = new URL(Deno.env.get(urlEnv) ?? fallback);
  const token = Deno.env.get(tokenEnv);
  const requestInit = token ? { headers: { Authorization: `Bearer ${token}` } } : undefined;
  const client = new Client({ name: 'sailing-signup', version: '0.1.0' });
  if (url.pathname.endsWith('/sse')) {
    await client.connect(new SSEClientTransport(url, { requestInit }));
  } else {
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit }));
  }
  try { return await fn(client); } finally { await client.close(); }
}

// deno-lint-ignore no-explicit-any
async function callJson(client: Client, name: string, args: Record<string, unknown>): Promise<any> {
  const res = await client.callTool({ name, arguments: args });
  if (res.isError) throw new Error(`${name} failed: ${JSON.stringify(res.content)}`);
  if (res.structuredContent) return res.structuredContent;
  const text = (res.content as { type: string; text?: string }[]).find((c) => c.type === 'text')?.text;
  if (!text) throw new Error(`${name} returned no text`);
  return JSON.parse(text);
}

Deno.serve(async (req) => {
  const secret = Deno.env.get('CRON_SECRET');
  if (secret && req.headers.get('x-cron-secret') !== secret) {
    return new Response('forbidden', { status: 403 });
  }
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  const now = new Date();
  const horizon = new Date(now.getTime() + WINDOW_HOURS * 3600_000);
  const { data: sails, error } = await db.from('sails')
    .select('id, starts_at, ends_at')
    .eq('status', 'scheduled')
    .gte('ends_at', now.toISOString())
    .lte('starts_at', horizon.toISOString());
  if (error) return new Response(error.message, { status: 500 });
  if (!sails?.length) return Response.json({ updated: 0 });

  let marine: { raw_forecast?: string };
  let alerts: string[] = [];
  let hourly: HourlyForecast | null = null;
  try {
    [[marine, alerts], hourly] = await Promise.all([
      withMcp('MARINE_MCP_URL', 'https://marine-mcp.tomschenkjr.net/sse', 'MARINE_MCP_TOKEN', async (c) => {
        const forecast = await callJson(c, 'get_nearshore_forecast', { zone_id: ZONE });
        const a = await callJson(c, 'get_marine_alerts', { zone_id: ZONE });
        // deno-lint-ignore no-explicit-any
        const names = (a.alerts ?? []).map((x: any) => x.event ?? x.headline ?? x.title ?? 'Marine alert');
        return [forecast, names] as [{ raw_forecast?: string }, string[]];
      }),
      withMcp('WEATHER_MCP_URL', 'https://weather-mcp.tomschenkjr.net/sse', 'WEATHER_MCP_TOKEN',
        (c) => callJson(c, 'get_hourly_forecast', HARBOR)).catch(() => null),   // temp is nice-to-have
    ]);
  } catch (e) {
    return new Response(`MCP error: ${(e as Error).message}`, { status: 502 });
  }

  const periods = parseNearshore(marine.raw_forecast ?? '');
  const rows = sails.map((s) => ({
    sail_id: s.id,
    fetched_at: now.toISOString(),
    ...forecastFor({ start: Date.parse(s.starts_at), end: Date.parse(s.ends_at) }, periods, hourly, alerts),
  }));
  const { error: upErr } = await db.from('forecasts').upsert(rows);
  if (upErr) return new Response(upErr.message, { status: 500 });
  return Response.json({ updated: rows.length, periods: periods.length, verdicts: rows.map((r) => r.verdict) });
});
