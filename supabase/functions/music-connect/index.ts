// Connect Spotify / Tidal accounts and import favourite artists, songs and genres (#14).
//
//   POST {action:"status"}                 → which services are set up (signed-in user)
//   POST {action:"start", service, return_to?} → URL to the service's approval page (signed-in user);
//                                             return_to "profile" (default) or "setup" picks the page it lands on
//   GET  /music-connect/callback?code&state → the service sends people back here; we store
//                                             encrypted tokens, import, and redirect to the app
//   POST {action:"sync", service}          → re-import now (signed-in user)
//   POST {action:"sync_all"}               → weekly re-import of everyone (x-cron-secret)
//
// Env: SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET, TIDAL_CLIENT_ID, MUSIC_TOKEN_KEY, APP_URL, CRON_SECRET
// (SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { HttpError, providers, SERVICES, type Creds, type Service, type Tokens } from './providers.ts';

const env = (k: string) => Deno.env.get(k) ?? '';
const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'));
const redirectUri = `${env('SUPABASE_URL')}/functions/v1/music-connect/callback`;
const appUrl = env('APP_URL');

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

function creds(service: Service): Creds | null {
  const id = env(service === 'spotify' ? 'SPOTIFY_CLIENT_ID' : 'TIDAL_CLIENT_ID');
  if (!id || !env('MUSIC_TOKEN_KEY')) return null;
  if (service === 'spotify' && !env('SPOTIFY_CLIENT_SECRET')) return null;
  return { clientId: id, clientSecret: service === 'spotify' ? env('SPOTIFY_CLIENT_SECRET') : null };
}
const isService = (s: unknown): s is Service => SERVICES.includes(s as Service);

// --- PKCE + random -----------------------------------------------------------
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = (n: number) => b64url(crypto.getRandomValues(new Uint8Array(n)));
const challengeFor = async (verifier: string) =>
  b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));

// --- Token encryption (AES-GCM, key derived from MUSIC_TOKEN_KEY) ------------
let keyPromise: Promise<CryptoKey> | null = null;
const key = () => (keyPromise ??= crypto.subtle.digest('SHA-256', new TextEncoder().encode(env('MUSIC_TOKEN_KEY')))
  .then((raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])));
async function seal(t: Tokens): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(), new TextEncoder().encode(JSON.stringify(t))));
  const out = new Uint8Array(iv.length + ct.length); out.set(iv); out.set(ct, iv.length);
  return btoa(String.fromCharCode(...out));
}
async function open(cipher: string): Promise<Tokens> {
  const all = Uint8Array.from(atob(cipher), (c) => c.charCodeAt(0));
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12) }, await key(), all.slice(12));
  return JSON.parse(new TextDecoder().decode(pt));
}

// --- Who is calling ----------------------------------------------------------
async function caller(req: Request): Promise<string> {
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data, error } = await db.auth.getUser(jwt);
  if (error || !data.user) throw new HttpError(401, 'Sign in first');
  const { data: p } = await db.from('profiles').select('status').eq('id', data.user.id).maybeSingle();
  if (p?.status !== 'approved') throw new HttpError(403, 'Your account has not been approved yet');
  return data.user.id;
}

// --- Import ------------------------------------------------------------------
async function sync(userId: string, service: Service) {
  const c = creds(service);
  if (!c) throw new HttpError(400, `${service} isn't set up`);
  const { data: row } = await db.from('music_connections').select('token_cipher').eq('user_id', userId).eq('service', service).maybeSingle();
  if (!row) throw new HttpError(404, `No ${service} account connected`);
  const p = providers[service];
  try {
    let t = await open(row.token_cipher);
    if (t.expires_at < Date.now() + 60_000) {
      if (!t.refresh_token) throw new HttpError(401, 'expired');
      t = await p.refresh(fetch, c, t.refresh_token);
      await db.from('music_connections').update({ token_cipher: await seal(t) }).eq('user_id', userId).eq('service', service);
    }
    const who = await p.identity(fetch, t.access_token);
    const fav = service === 'tidal' ? await providers.tidal.favourites(fetch, t.access_token, who.country ?? null)
                                    : await providers.spotify.favourites(fetch, t.access_token);
    const now = new Date().toISOString();
    await db.from('music_imports').upsert({ user_id: userId, service, ...fav, synced_at: now });
    await db.from('music_connections').update({ display_name: who.name, external_id: who.id, last_synced_at: now, last_error: null })
      .eq('user_id', userId).eq('service', service);
    return fav;
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    const msg = status === 400 || status === 401 ? 'Reconnect needed: the service no longer accepts our access.'
      : status === 403 ? (service === 'spotify' ? 'Spotify refused access. Ask a captain to add your Spotify email to the app’s user list.' : 'Tidal refused access.')
      : `Import failed (${status}). Try again later.`;
    await db.from('music_connections').update({ last_error: msg }).eq('user_id', userId).eq('service', service);
    console.error(service, userId, (e as Error).message);
    throw new HttpError(status === 500 ? 502 : status, msg);
  }
}

// --- Callback from Spotify / Tidal --------------------------------------------
async function callback(url: URL): Promise<Response> {
  const state = url.searchParams.get('state') ?? '';
  const { data: st } = await db.from('music_oauth_states').delete().eq('state', state).select().maybeSingle();
  // Only the allow-listed targets; anything else lands on the Profile.
  const target = st?.return_to === 'setup' ? 'setup' : 'profile';
  const back = (service: string, outcome: string) =>
    Response.redirect(`${appUrl}#/${target}/music/${encodeURIComponent(service)}/${encodeURIComponent(outcome)}`, 302);
  if (!st) return back('unknown', 'expired');
  const service = st.service as Service;
  if (url.searchParams.get('error')) return back(service, url.searchParams.get('error') === 'access_denied' ? 'cancelled' : 'refused');
  if (Date.now() - new Date(st.created_at).getTime() > 15 * 60_000) return back(service, 'expired');
  const c = creds(service);
  if (!c) return back(service, 'not-set-up');
  try {
    const p = providers[service];
    const t = await p.exchange(fetch, c, url.searchParams.get('code') ?? '', st.code_verifier, redirectUri);
    const who = await p.identity(fetch, t.access_token);
    await db.from('music_connections').upsert({
      user_id: st.user_id, service, external_id: who.id, display_name: who.name,
      token_cipher: await seal(t), scopes: t.scope ?? p.scopes, connected_at: new Date().toISOString(), last_error: null,
    });
    await sync(st.user_id, service).catch(() => null);   // a failed first import shows on the Profile
    return back(service, 'connected');
  } catch (e) {
    console.error('callback', service, (e as Error).message);
    return back(service, e instanceof HttpError && e.status === 403 ? 'not-allowed' : 'failed');
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  const url = new URL(req.url);
  try {
    if (req.method === 'GET' && url.pathname.endsWith('/callback')) return await callback(url);
    if (req.method !== 'POST') return reply({ error: 'Not found' }, 404);
    const body = await req.json().catch(() => ({}));

    if (body.action === 'sync_all') {
      if (!env('CRON_SECRET') || req.headers.get('x-cron-secret') !== env('CRON_SECRET')) return reply({ error: 'forbidden' }, 403);
      // Clean up abandoned logins, then re-import anyone not synced in 6 days.
      await db.from('music_oauth_states').delete().lt('created_at', new Date(Date.now() - 3600_000).toISOString());
      const cutoff = new Date(Date.now() - 6 * 86400_000).toISOString();
      const { data: due } = await db.from('music_connections').select('user_id, service')
        .or(`last_synced_at.is.null,last_synced_at.lt.${cutoff}`).limit(100);
      let ok = 0;
      for (const d of due ?? []) { try { await sync(d.user_id, d.service as Service); ok++; } catch { /* recorded in last_error */ } }
      return reply({ synced: ok, attempted: due?.length ?? 0 });
    }

    const me = await caller(req);
    if (body.action === 'status') {
      return reply({ available: Object.fromEntries(SERVICES.map((s) => [s, Boolean(creds(s))])) });
    }
    if (!isService(body.service)) return reply({ error: 'Pick spotify or tidal' }, 400);
    const service: Service = body.service;

    if (body.action === 'start') {
      const c = creds(service);
      if (!c) return reply({ error: `${service} isn't set up yet` }, 400);
      if (!appUrl) return reply({ error: 'APP_URL is not set' }, 500);
      const state = random(24);
      const verifier = random(48);
      // Only the setup flow sets a return target, so the profile path works before the migration is applied.
      const returnTo = body.return_to === 'setup' ? { return_to: 'setup' } : {};
      const { error } = await db.from('music_oauth_states').insert({ state, user_id: me, service, code_verifier: verifier, ...returnTo });
      if (error) throw new Error(error.message);
      return reply({ url: providers[service].authorizeUrl(c, redirectUri, state, await challengeFor(verifier)) });
    }
    if (body.action === 'sync') return reply({ imported: await sync(me, service) });
    return reply({ error: 'Unknown action' }, 400);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error((e as Error).message);
    return reply({ error: status === 500 ? 'Something went wrong' : (e as Error).message }, status);
  }
});
