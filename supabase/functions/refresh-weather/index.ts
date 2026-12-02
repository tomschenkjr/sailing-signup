// Weather for upcoming sails, via Tom's Chicago Marine Knowledge MCP server
// (tool: get_sailing_conditions). No direct calls to NOAA or other data sources.
//
// The tool reports current conditions and the current nearshore forecast period,
// so this only stores conditions for sails starting within the next 24 hours.
//
// Env: MARINE_KNOWLEDGE_MCP_URL (required), MARINE_KNOWLEDGE_MCP_TOKEN (optional bearer),
//      CRON_SECRET, plus Supabase's built-in SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { Client } from 'npm:@modelcontextprotocol/sdk@1/client/index.js';
import { StreamableHTTPClientTransport } from 'npm:@modelcontextprotocol/sdk@1/client/streamableHttp.js';
import { SSEClientTransport } from 'npm:@modelcontextprotocol/sdk@1/client/sse.js';
import { toForecast, type SailingConditions } from './verdict.ts';

const WINDOW_HOURS = 24;

async function getSailingConditions(): Promise<SailingConditions> {
  const url = new URL(Deno.env.get('MARINE_KNOWLEDGE_MCP_URL')!);
  const token = Deno.env.get('MARINE_KNOWLEDGE_MCP_TOKEN');
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

  const client = new Client({ name: 'sailing-signup', version: '0.1.0' });
  // Streamable HTTP first; fall back to SSE for servers that only speak /sse.
  try {
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
  } catch {
    await client.connect(new SSEClientTransport(url, { requestInit: { headers } }));
  }
  try {
    const res = await client.callTool({
      name: 'get_sailing_conditions',
      arguments: { area_id: 'chicago_lakefront' },
    });
    if (res.isError) throw new Error(`get_sailing_conditions failed: ${JSON.stringify(res.content)}`);
    if (res.structuredContent) return res.structuredContent as SailingConditions;
    const text = (res.content as { type: string; text?: string }[]).find((c) => c.type === 'text')?.text;
    if (!text) throw new Error('get_sailing_conditions returned no text');
    return JSON.parse(text);
  } finally {
    await client.close();
  }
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
    .select('id')
    .eq('status', 'scheduled')
    .gte('ends_at', now.toISOString())
    .lte('starts_at', horizon.toISOString());
  if (error) return new Response(error.message, { status: 500 });
  if (!sails?.length) return Response.json({ updated: 0 });

  let conditions: SailingConditions;
  try {
    conditions = await getSailingConditions();
  } catch (e) {
    return new Response(`MCP error: ${(e as Error).message}`, { status: 502 });
  }

  const f = toForecast(conditions);
  const rows = sails.map((s) => ({ sail_id: s.id, fetched_at: now.toISOString(), temp_f: null, gust_kt: null, ...f }));
  const { error: upErr } = await db.from('forecasts').upsert(rows);
  if (upErr) return new Response(upErr.message, { status: 500 });
  return Response.json({ updated: rows.length, verdict: f.verdict });
});
