import { describe, expect, it } from 'vitest';
import { authorizationId } from './oauth';

describe('authorizationId', () => {
  it('reads the id from the hash query', () => {
    expect(authorizationId(new URLSearchParams('authorization_id=abc'), '')).toBe('abc');
  });
  it('falls back to the page query', () => {
    expect(authorizationId(new URLSearchParams(''), '?authorization_id=xyz')).toBe('xyz');
  });
  it('returns null when missing or blank', () => {
    expect(authorizationId(new URLSearchParams(''), '')).toBeNull();
    expect(authorizationId(new URLSearchParams('authorization_id=%20'), '')).toBeNull();
  });
});
