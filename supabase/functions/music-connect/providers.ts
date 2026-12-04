// Spotify and Tidal: OAuth (authorization code + PKCE) and reading someone's favourites.
// No Deno globals here so the parsers can be unit-tested with Node (tests/music).

export type Service = 'spotify' | 'tidal';
export const SERVICES: Service[] = ['spotify', 'tidal'];

export interface Tokens { access_token: string; refresh_token: string | null; expires_at: number; scope?: string }
export interface Identity { id: string; name: string | null; country?: string | null }
export interface Favourites { genres: string[]; artists: string[]; songs: string[] }
export interface Creds { clientId: string; clientSecret?: string | null }

type Fetch = typeof fetch;
const LIMIT = 25;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** Keep the first spelling of each item (case-insensitive), drop blanks, cap the list. */
export function uniq(items: (string | null | undefined)[], max = LIMIT): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const v = (raw ?? '').trim().slice(0, 100);
    if (!v || seen.has(v.toLowerCase())) continue;
    seen.add(v.toLowerCase());
    out.push(v);
    if (out.length >= max) break;
  }
  return out;
}

/** Most frequent first; ties keep first-seen order. */
export function byFrequency(items: string[], max = 10): string[] {
  const counts = new Map<string, { name: string; n: number; first: number }>();
  items.forEach((raw, i) => {
    const v = raw.trim();
    if (!v) return;
    const k = v.toLowerCase();
    const c = counts.get(k);
    if (c) c.n++; else counts.set(k, { name: v, n: 1, first: i });
  });
  return [...counts.values()].sort((a, b) => b.n - a.n || a.first - b.first).slice(0, max).map((c) => c.name);
}

/** "seven nation army" → "Seven Nation Army"-ish: only fixes all-lowercase genre tags. */
export function tidyGenre(g: string): string {
  return g === g.toLowerCase() ? g.replace(/\b[a-z]/g, (c) => c.toUpperCase()) : g;
}

const song = (title: string | undefined, artist: string | undefined) =>
  title ? (artist ? `${title} — ${artist}` : title) : null;

async function json(r: Response, what: string) {
  const text = await r.text();
  if (!r.ok) throw new HttpError(r.status, `${what}: ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

function tokensFrom(body: Record<string, unknown>, previousRefresh: string | null = null): Tokens {
  return {
    access_token: String(body.access_token),
    refresh_token: (body.refresh_token as string | undefined) ?? previousRefresh,
    expires_at: Date.now() + Number(body.expires_in ?? 3600) * 1000,
    scope: body.scope as string | undefined,
  };
}

// ---------------------------------------------------------------------------
// Spotify (Web API). Development Mode: owner needs Premium, max 5 allowlisted users.
// ---------------------------------------------------------------------------

export const spotify = {
  scopes: 'user-top-read user-library-read',

  authorizeUrl(c: Creds, redirectUri: string, state: string, challenge: string) {
    const q = new URLSearchParams({
      client_id: c.clientId, response_type: 'code', redirect_uri: redirectUri, state,
      scope: spotify.scopes, code_challenge_method: 'S256', code_challenge: challenge,
    });
    return `https://accounts.spotify.com/authorize?${q}`;
  },

  async token(f: Fetch, c: Creds, form: Record<string, string>, previousRefresh: string | null = null) {
    const r = await f('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: 'Basic ' + btoa(`${c.clientId}:${c.clientSecret ?? ''}`),
      },
      body: new URLSearchParams(form),
    });
    return tokensFrom(await json(r, 'Spotify token'), previousRefresh);
  },

  exchange(f: Fetch, c: Creds, code: string, verifier: string, redirectUri: string) {
    return spotify.token(f, c, { grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier });
  },

  refresh(f: Fetch, c: Creds, refreshToken: string) {
    return spotify.token(f, c, { grant_type: 'refresh_token', refresh_token: refreshToken }, refreshToken);
  },

  async identity(f: Fetch, access: string): Promise<Identity> {
    const me = await json(await f('https://api.spotify.com/v1/me', { headers: { Authorization: `Bearer ${access}` } }), 'Spotify profile');
    return { id: me.id, name: me.display_name ?? me.id ?? null, country: me.country ?? null };
  },

  async favourites(f: Fetch, access: string): Promise<Favourites> {
    const get = (path: string) => f(`https://api.spotify.com/v1${path}`, { headers: { Authorization: `Bearer ${access}` } })
      .then((r) => json(r, `Spotify ${path.split('?')[0]}`));
    const [artists, tracks] = await Promise.all([
      get('/me/top/artists?limit=25&time_range=medium_term'),
      get('/me/top/tracks?limit=25&time_range=medium_term'),
    ]);
    // New or quiet accounts have no "top" yet: fall back to saved tracks.
    const saved = (tracks.items ?? []).length ? null : await get('/me/tracks?limit=25');
    return parseSpotify(artists, tracks, saved);
  },
};

// deno-lint-ignore no-explicit-any
export function parseSpotify(topArtists: any, topTracks: any, savedTracks: any = null): Favourites {
  const artists = (topArtists?.items ?? []) as { name: string; genres?: string[] }[];
  // deno-lint-ignore no-explicit-any
  const tracks = ((topTracks?.items ?? []).length ? topTracks.items : (savedTracks?.items ?? []).map((i: any) => i.track)) as
    { name: string; artists?: { name: string }[] }[];
  return {
    genres: byFrequency(artists.flatMap((a) => a.genres ?? []).map(tidyGenre)),
    artists: uniq([...artists.map((a) => a.name), ...tracks.flatMap((t) => t?.artists?.[0]?.name ?? [])]),
    songs: uniq(tracks.map((t) => song(t?.name, t?.artists?.[0]?.name))),
  };
}

// ---------------------------------------------------------------------------
// Tidal (openapi.tidal.com/v2, JSON:API). PKCE public client: no secret needed.
// ---------------------------------------------------------------------------

const TIDAL_API = 'https://openapi.tidal.com/v2';
const tidalHeaders = (access: string) => ({ Authorization: `Bearer ${access}`, Accept: 'application/vnd.api+json' });

export const tidal = {
  scopes: 'user.read collection.read',

  authorizeUrl(c: Creds, redirectUri: string, state: string, challenge: string) {
    const q = new URLSearchParams({
      response_type: 'code', client_id: c.clientId, redirect_uri: redirectUri, state,
      scope: tidal.scopes, code_challenge_method: 'S256', code_challenge: challenge,
    });
    return `https://login.tidal.com/authorize?${q}`;
  },

  async token(f: Fetch, form: Record<string, string>, previousRefresh: string | null = null) {
    const r = await f('https://auth.tidal.com/v1/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form),
    });
    return tokensFrom(await json(r, 'Tidal token'), previousRefresh);
  },

  exchange(f: Fetch, c: Creds, code: string, verifier: string, redirectUri: string) {
    return tidal.token(f, { grant_type: 'authorization_code', client_id: c.clientId, code, redirect_uri: redirectUri, code_verifier: verifier });
  },

  refresh(f: Fetch, c: Creds, refreshToken: string) {
    return tidal.token(f, { grant_type: 'refresh_token', client_id: c.clientId, refresh_token: refreshToken }, refreshToken);
  },

  async identity(f: Fetch, access: string): Promise<Identity> {
    const me = await json(await f(`${TIDAL_API}/users/me`, { headers: tidalHeaders(access) }), 'Tidal profile');
    const a = me.data?.attributes ?? {};
    const name = [a.firstName, a.lastName].filter(Boolean).join(' ') || a.username || null;
    return { id: String(me.data?.id ?? ''), name, country: a.country ?? null };
  },

  async favourites(f: Fetch, access: string, country: string | null): Promise<Favourites> {
    const get = (path: string) => f(`${TIDAL_API}${path}`, { headers: tidalHeaders(access) }).then((r) => json(r, `Tidal ${path.split('?')[0]}`));
    const [artists, tracks] = await Promise.all([
      get('/userCollectionArtists/me/relationships/items?include=items&sort=-addedAt'),
      get('/userCollectionTracks/me/relationships/items?include=items&sort=-addedAt'),
    ]);
    // The collection only links to tracks; one more call gets their artists and genres.
    const ids = ((tracks.data ?? []) as { id: string; type: string }[]).filter((d) => d.type === 'tracks').slice(0, 20).map((d) => d.id);
    let detail = null;
    if (ids.length) {
      const q = new URLSearchParams({ countryCode: country || 'US' });
      ids.forEach((id) => q.append('filter[id]', id));
      q.append('include', 'artists');
      q.append('include', 'genres');
      detail = await get(`/tracks?${q}`).catch(() => null);   // still keep titles if this fails
    }
    return parseTidal(artists, tracks, detail);
  },
};

// deno-lint-ignore no-explicit-any
type Doc = { data?: any; included?: any[] } | null;

export function parseTidal(artistsDoc: Doc, tracksDoc: Doc, trackDetail: Doc = null): Favourites {
  const byKey = new Map<string, { type: string; id: string; attributes?: Record<string, unknown>; relationships?: Record<string, { data?: { id: string; type: string }[] }> }>();
  for (const doc of [artistsDoc, tracksDoc, trackDetail]) {
    for (const r of [...(doc?.included ?? []), ...(Array.isArray(doc?.data) && doc === trackDetail ? doc!.data : [])]) {
      byKey.set(`${r.type}:${r.id}`, r);
    }
  }
  const nameOf = (type: string, id: string) => {
    const a = byKey.get(`${type}:${id}`)?.attributes ?? {};
    return (a.name ?? a.title ?? a.genreName ?? null) as string | null;
  };
  const collectedArtists = ((artistsDoc?.data ?? []) as { id: string; type: string }[]).map((d) => nameOf('artists', d.id));
  const trackIds = ((tracksDoc?.data ?? []) as { id: string; type: string }[]).filter((d) => d.type === 'tracks').map((d) => d.id);

  const genres: string[] = [];
  const trackArtists: string[] = [];
  const songs = trackIds.map((id) => {
    const t = byKey.get(`tracks:${id}`);
    const artistIds = t?.relationships?.artists?.data ?? [];
    const first = artistIds[0] ? nameOf('artists', artistIds[0].id) : null;
    if (first) trackArtists.push(first);
    for (const g of t?.relationships?.genres?.data ?? []) { const n = nameOf('genres', g.id); if (n) genres.push(tidyGenre(n)); }
    return song(nameOf('tracks', id) ?? undefined, first ?? undefined);
  });
  return { genres: byFrequency(genres), artists: uniq([...collectedArtists, ...trackArtists]), songs: uniq(songs) };
}

export const providers = { spotify, tidal } as const;
