// Run: node --experimental-strip-types tests/music/providers.test.mjs
import assert from 'node:assert/strict';
import { byFrequency, parseSpotify, parseTidal, spotify, tidal, uniq } from '../../supabase/functions/music-connect/providers.ts';

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('ok', name); };

await t('uniq keeps first spelling, drops blanks, caps', () => {
  assert.deepEqual(uniq(['Sade', ' sade ', '', null, 'Steely Dan']), ['Sade', 'Steely Dan']);
  assert.equal(uniq(Array.from({ length: 40 }, (_, i) => 'a' + i)).length, 25);
});

await t('byFrequency orders by count then first seen', () => {
  assert.deepEqual(byFrequency(['jazz', 'soul', 'Soul', 'funk', 'jazz', 'soul']), ['soul', 'jazz', 'funk']);
});

await t('Spotify: top artists, genres and songs', () => {
  const f = parseSpotify(
    { items: [{ name: 'Steely Dan', genres: ['yacht rock', 'soft rock'] }, { name: 'Sade', genres: ['quiet storm', 'yacht rock'] }] },
    { items: [{ name: 'Peg', artists: [{ name: 'Steely Dan' }] }, { name: 'Lovers Rock', artists: [{ name: 'Sade' }, { name: 'X' }] }] },
  );
  assert.deepEqual(f.genres, ['Yacht Rock', 'Soft Rock', 'Quiet Storm']);
  assert.deepEqual(f.artists, ['Steely Dan', 'Sade']);
  assert.deepEqual(f.songs, ['Peg — Steely Dan', 'Lovers Rock — Sade']);
});

await t('Spotify: falls back to saved tracks when there are no top tracks', () => {
  const f = parseSpotify({ items: [] }, { items: [] }, { items: [{ track: { name: 'Aja', artists: [{ name: 'Steely Dan' }] } }] });
  assert.deepEqual(f.songs, ['Aja — Steely Dan']);
  assert.deepEqual(f.artists, ['Steely Dan']);
});

await t('Tidal: collection artists, tracks with artists and genres', () => {
  const artistsDoc = { data: [{ id: '1', type: 'artists' }, { id: '2', type: 'artists' }],
    included: [{ id: '1', type: 'artists', attributes: { name: 'Khruangbin' } }, { id: '2', type: 'artists', attributes: { name: 'Sade' } }] };
  const tracksDoc = { data: [{ id: '10', type: 'tracks' }, { id: '11', type: 'tracks' }],
    included: [{ id: '10', type: 'tracks', attributes: { title: 'Time (You and I)' } }, { id: '11', type: 'tracks', attributes: { title: 'Peg' } }] };
  const detail = {
    data: [
      { id: '10', type: 'tracks', attributes: { title: 'Time (You and I)' }, relationships: { artists: { data: [{ id: '1', type: 'artists' }] }, genres: { data: [{ id: 'g1', type: 'genres' }] } } },
      { id: '11', type: 'tracks', attributes: { title: 'Peg' }, relationships: { artists: { data: [{ id: '3', type: 'artists' }] }, genres: { data: [{ id: 'g2', type: 'genres' }, { id: 'g1', type: 'genres' }] } } },
    ],
    included: [{ id: '3', type: 'artists', attributes: { name: 'Steely Dan' } }, { id: 'g1', type: 'genres', attributes: { genreName: 'Funk' } }, { id: 'g2', type: 'genres', attributes: { genreName: 'Rock' } }],
  };
  const f = parseTidal(artistsDoc, tracksDoc, detail);
  assert.deepEqual(f.artists, ['Khruangbin', 'Sade', 'Steely Dan']);
  assert.deepEqual(f.songs, ['Time (You and I) — Khruangbin', 'Peg — Steely Dan']);
  assert.deepEqual(f.genres, ['Funk', 'Rock']);
});

await t('Tidal: keeps track titles when the detail call fails', () => {
  const f = parseTidal({ data: [] }, { data: [{ id: '11', type: 'tracks' }], included: [{ id: '11', type: 'tracks', attributes: { title: 'Peg' } }] }, null);
  assert.deepEqual(f.songs, ['Peg']);
});

await t('authorize URLs carry PKCE, state, scopes and the redirect', () => {
  const s = new URL(spotify.authorizeUrl({ clientId: 'abc' }, 'https://x.supabase.co/functions/v1/music-connect/callback', 'st', 'ch'));
  assert.equal(s.origin + s.pathname, 'https://accounts.spotify.com/authorize');
  assert.equal(s.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(s.searchParams.get('scope'), 'user-top-read user-library-read');
  const d = new URL(tidal.authorizeUrl({ clientId: 'abc' }, 'https://r', 'st', 'ch'));
  assert.equal(d.origin + d.pathname, 'https://login.tidal.com/authorize');
  assert.equal(d.searchParams.get('scope'), 'user.read collection.read');
  assert.equal(d.searchParams.get('state'), 'st');
});

await t('token exchange: Spotify uses Basic auth, Tidal sends client_id; refresh keeps the old refresh token', async () => {
  const calls = [];
  const fake = async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify({ access_token: 'A', expires_in: 3600 }), { status: 200 }); };
  const s = await spotify.exchange(fake, { clientId: 'id', clientSecret: 'sec' }, 'code', 'ver', 'https://r');
  assert.equal(calls[0].init.headers.Authorization, 'Basic ' + btoa('id:sec'));
  assert.equal(new URLSearchParams(calls[0].init.body).get('code_verifier'), 'ver');
  assert.equal(s.access_token, 'A');
  await tidal.exchange(fake, { clientId: 'tid' }, 'code', 'ver', 'https://r');
  assert.equal(new URLSearchParams(calls[1].init.body).get('client_id'), 'tid');
  const r = await tidal.refresh(fake, { clientId: 'tid' }, 'OLD');
  assert.equal(r.refresh_token, 'OLD');
});

await t('a 403 from Spotify surfaces as an HttpError with the status', async () => {
  const fake = async () => new Response('{"error":{"status":403,"message":"user not registered"}}', { status: 403 });
  await assert.rejects(spotify.identity(fake, 'A'), (e) => e.status === 403);
});

console.log(`music provider tests passed (${n})`);
