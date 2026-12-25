import { describe, expect, it } from 'vitest';
import { displayName, fmtDay, fmtRange, fmtTime, signupNotOpen, signupsClosed } from './format';

// Sails are shown in Chicago time whatever the browser's zone.
describe('format (Chicago time)', () => {
  it('shows the Chicago day for a late-evening sail that is already the next day in UTC', () => {
    // 7:30 PM CDT on Sat, Jul 3, 2027 = 00:30 UTC on Jul 4
    expect(fmtDay('2027-07-04T00:30:00Z')).toBe('Sat, Jul 3');
    expect(fmtTime('2027-07-04T00:30:00Z')).toBe('7:30 PM');
  });

  it('formats a range on one day', () => {
    expect(fmtRange('2027-06-12T23:00:00Z', '2027-06-13T02:00:00Z')).toBe('Sat, Jun 12 · 6:00 PM–9:00 PM');
  });

  it('handles the daylight-saving change', () => {
    // 10:30 AM CST in winter is 16:30 UTC; in summer (CDT) it's 15:30 UTC
    expect(fmtTime('2027-01-09T16:30:00Z')).toBe('10:30 AM');
    expect(fmtTime('2027-05-29T15:30:00Z')).toBe('10:30 AM');
  });
});

describe('displayName', () => {
  it('prefers the trimmed name, then email, then "Someone"', () => {
    expect(displayName({ full_name: '  Priya ', email: 'p@example.com' })).toBe('Priya');
    expect(displayName({ full_name: '   ', email: 'p@example.com' })).toBe('p@example.com');
    expect(displayName(null)).toBe('Someone');
  });
});

describe('signupsClosed (#60)', () => {
  const locksAt = '2026-12-10T15:00:00Z';
  it('is open before the lock time', () => expect(signupsClosed(locksAt, new Date('2026-12-10T14:59:59Z'))).toBe(false));
  it('is closed at and after the lock time', () => {
    expect(signupsClosed(locksAt, new Date('2026-12-10T15:00:00Z'))).toBe(true);
    expect(signupsClosed(locksAt, new Date('2026-12-11T00:00:00Z'))).toBe(true);
  });
});

describe('signupNotOpen (#75)', () => {
  const now = new Date('2026-12-08T12:00:00Z');
  it('holds a passenger back until their window opens', () => {
    expect(signupNotOpen('2026-12-22T12:00:00Z', now)).toBe(true);
    expect(signupNotOpen('2026-12-08T12:00:00Z', now)).toBe(false);
    expect(signupNotOpen('2026-12-01T12:00:00Z', now)).toBe(false);
  });
  it('treats a missing time as open', () => {
    expect(signupNotOpen(null, now)).toBe(false);
    expect(signupNotOpen(undefined, now)).toBe(false);
  });
});
