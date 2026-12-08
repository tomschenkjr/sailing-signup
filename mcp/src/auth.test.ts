import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT, generateKeyPair, createLocalJWKSet, exportJWK } from 'jose';
import { AuthError, RateLimiter, bearerToken, requireCaptain, verifyToken } from './auth.js';

const { publicKey, privateKey } = await generateKeyPair('ES256');
const jwk = { ...(await exportJWK(publicKey)), alg: 'ES256', kid: 'k1' };
const cfg = { issuer: 'https://x.supabase.co/auth/v1', audience: 'authenticated', jwks: createLocalJWKSet({ keys: [jwk] }) };
const sign = (o: { iss?: string; aud?: string; exp?: string; sub?: string } = {}) =>
  new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: 'k1' }).setSubject(o.sub ?? 'user-1')
    .setIssuer(o.iss ?? cfg.issuer).setAudience(o.aud ?? 'authenticated').setExpirationTime(o.exp ?? '5m').sign(privateKey);

test('accepts a valid token and returns the user id', async () => {
  assert.equal(await verifyToken(await sign(), cfg), 'user-1');
});
test('rejects wrong issuer, audience, expiry and garbage with 401', async () => {
  for (const t of [await sign({ iss: 'https://evil/auth/v1' }), await sign({ aud: 'other' }), await sign({ exp: '-1m' }), 'nope']) {
    await assert.rejects(verifyToken(t, cfg), (e: AuthError) => e.status === 401);
  }
});
test('rejects tokens signed by another key', async () => {
  const other = await generateKeyPair('ES256');
  const t = await new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: 'k1' }).setSubject('u').setIssuer(cfg.issuer).setAudience('authenticated').setExpirationTime('5m').sign(other.privateKey);
  await assert.rejects(verifyToken(t, cfg), (e: AuthError) => e.status === 401);
});
test('only approved captains pass', () => {
  requireCaptain({ role: 'captain', status: 'approved' });
  for (const p of [null, { role: 'passenger', status: 'approved' }, { role: 'captain', status: 'pending' }]) {
    assert.throws(() => requireCaptain(p), (e: AuthError) => e.status === 403);
  }
});
test('parses bearer headers', () => {
  assert.equal(bearerToken('Bearer abc'), 'abc');
  assert.equal(bearerToken('Basic abc'), null);
  assert.equal(bearerToken(undefined), null);
});
test('rate limiter allows the limit per key per window, then resets', () => {
  let t = 0;
  const r = new RateLimiter(2, 1000, () => t);
  assert.ok(r.allow('a') && r.allow('a'));
  assert.ok(!r.allow('a'));
  assert.ok(r.allow('b'));
  t = 1000;
  assert.ok(r.allow('a'));
});
