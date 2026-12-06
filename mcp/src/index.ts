#!/usr/bin/env node
// MCP server for managing Sailing Signup from Claude or another agent.
//
// Local (default): stdio, acting as one captain with the Supabase service-role key.
//   Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and CAPTAIN_USER_ID (their account id, which
//   survives email changes, #30) or CAPTAIN_EMAIL (SAILOR_EMAIL is still accepted from older configs).
// Hosted: MCP_TRANSPORT=http (or --http) serves Streamable HTTP at /mcp. Each request acts as the
//   signed-in captain from the Supabase OAuth access token; CAPTAIN_* are ignored.
//   Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, MCP_PUBLIC_URL, PORT (3000), MCP_OAUTH_AUDIENCE ("authenticated").
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { admin, createServer, setDefaultActor, url } from './tools.js';
import { startHttp } from './http.js';

if (process.env.MCP_TRANSPORT === 'http' || process.argv.includes('--http')) {
  const baseUrl = process.env.MCP_PUBLIC_URL;
  if (!baseUrl) { console.error('Set MCP_PUBLIC_URL (e.g. https://sailing-mcp.tomschenkjr.net)'); process.exit(1); }
  startHttp({ port: Number(process.env.PORT ?? 3000), supabaseUrl: url!, baseUrl, audience: process.env.MCP_OAUTH_AUDIENCE || undefined });
} else {
  const captainId = process.env.CAPTAIN_USER_ID?.trim();
  const captainEmail = process.env.CAPTAIN_EMAIL ?? process.env.SAILOR_EMAIL;
  if (!(captainId || captainEmail)) {
    console.error('Set CAPTAIN_USER_ID (or CAPTAIN_EMAIL)');
    process.exit(1);
  }
  const actorQuery = admin.from('profiles').select('id, full_name, role, status');
  const { data: actor, error: actorErr } = await (captainId ? actorQuery.eq('id', captainId) : actorQuery.ilike('email', captainEmail!)).maybeSingle();
  if (actorErr || !actor || actor.role !== 'captain' || actor.status !== 'approved') {
    console.error(`${captainId ? `CAPTAIN_USER_ID ${captainId}` : `CAPTAIN_EMAIL ${captainEmail}`} must be an approved captain in the app`);
    process.exit(1);
  }
  setDefaultActor({ id: actor.id, full_name: actor.full_name });
  await createServer().connect(new StdioServerTransport());
}
