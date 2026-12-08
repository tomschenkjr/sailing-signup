// Token and captain checks for the hosted (HTTP) mode.
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

export type AuthConfig = { issuer: string; audience: string; jwks: JWTVerifyGetKey };

/** Supabase Auth issues tokens as `<project url>/auth/v1`, signed with keys published at its JWKS URL. */
export function authConfig(supabaseUrl: string, audience = 'authenticated'): AuthConfig {
  const issuer = `${supabaseUrl.replace(/\/+$/, '')}/auth/v1`;
  return { issuer, audience, jwks: createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`)) };
}

export class AuthError extends Error {
  constructor(public status: 401 | 403, message: string) { super(message); }
}

export const bearerToken = (header: string | undefined): string | null => {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? '');
  return m ? m[1] : null;
}

/** Verify signature, issuer, audience and expiry; return the user id (the `sub` claim). */
export async function verifyToken(token: string, cfg: AuthConfig): Promise<string> {
  try {
    const { payload } = await jwtVerify(token, cfg.jwks, { issuer: cfg.issuer, audience: cfg.audience, algorithms: ['RS256', 'ES256', 'EdDSA'] });
    if (!payload.sub) throw new Error('no subject');
    return payload.sub;
  } catch {
    throw new AuthError(401, 'Invalid or expired access token');
  }
}

/** Only approved captains may use the hosted server. */
export function requireCaptain(profile: { role: string; status: string } | null | undefined): void {
  if (!profile || profile.role !== 'captain' || profile.status !== 'approved') {
    throw new AuthError(403, 'This server is for approved captains only. Sign in with a captain account.');
  }
}

/** Fixed-window limiter, one counter per key. */
export class RateLimiter {
  private hits = new Map<string, { start: number; n: number }>();
  constructor(private limit = 60, private windowMs = 60_000, private now: () => number = Date.now) {}
  allow(key: string): boolean {
    const t = this.now();
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (t - v.start >= this.windowMs) this.hits.delete(k);
    const h = this.hits.get(key);
    if (!h || t - h.start >= this.windowMs) { this.hits.set(key, { start: t, n: 1 }); return true; }
    h.n += 1;
    return h.n <= this.limit;
  }
}
