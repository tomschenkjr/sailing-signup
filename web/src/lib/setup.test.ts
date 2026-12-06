import { beforeEach, describe, expect, it } from 'vitest';
import { parseHashQuery, parseRoute } from './router';
import {
  clampStep, clearFood, LAST_STEP, needsSetup, resetSetupSession, saveStep, savedStep, setupHeadsUp,
  shouldStartSetup, skippedThisSession, skipSetup, toggleOption,
} from './setup';

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as { sessionStorage?: unknown }).sessionStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
});

describe('setup steps', () => {
  it('keeps the step inside the flow', () => {
    expect(clampStep(-1)).toBe(0);
    expect(clampStep(99)).toBe(LAST_STEP);
    expect(clampStep(Number.NaN)).toBe(0);
  });
  it('remembers the step for the session', () => {
    expect(savedStep()).toBe(0);
    saveStep(4);
    expect(savedStep()).toBe(4);
    resetSetupSession();
    expect(savedStep()).toBe(0);
  });
  it('remembers a skip until the session resets', () => {
    expect(skippedThisSession()).toBe(false);
    skipSetup();
    expect(skippedThisSession()).toBe(true);
    resetSetupSession();
    expect(skippedThisSession()).toBe(false);
  });
});

describe('when setup shows', () => {
  const approved = { status: 'approved' as const, setup_completed_at: null };
  it('only for approved members who have not finished', () => {
    expect(needsSetup(approved)).toBe(true);
    expect(needsSetup({ ...approved, setup_completed_at: '2026-12-08T00:00:00Z' })).toBe(false);
    expect(needsSetup({ status: 'pending', setup_completed_at: null })).toBe(false);
    expect(needsSetup(null)).toBe(false);
  });
  it('redirects from the sails list, not from deep links, and not after a skip', () => {
    expect(shouldStartSetup(approved, [], false)).toBe(true);
    expect(shouldStartSetup(approved, ['sails', 'calendar'], false)).toBe(true);
    expect(shouldStartSetup(approved, ['sail', 'abc'], false)).toBe(false);
    expect(shouldStartSetup(approved, ['profile'], false)).toBe(false);
    expect(shouldStartSetup(approved, [], true)).toBe(false);
  });
});

describe('food picks', () => {
  it('toggles one option', () => {
    expect([...toggleOption(new Set(['a']), 'b')].sort()).toEqual(['a', 'b']);
    expect([...toggleOption(new Set(['a', 'b']), 'a')]).toEqual(['b']);
  });
  it('"No restrictions" clears only the food options', () => {
    expect([...clearFood(new Set(['veg', 'halal', 'motion']), ['veg', 'halal'])]).toEqual(['motion']);
  });
});

describe('captain heads-up', () => {
  it('counts first-timers, seasickness and allergy notes', () => {
    expect(setupHeadsUp([
      { sailing_experience: 'never', seasickness: 'often', dietary_note: 'Shellfish' },
      { sailing_experience: 'never', seasickness: 'sometimes', dietary_note: '  ' },
      { sailing_experience: 'crew', seasickness: 'never', dietary_note: null },
      { sailing_experience: null, seasickness: null, dietary_note: null },
    ])).toEqual(['2 first-time sailors', '1 seasick: often', '1 seasick: sometimes', '1 allergy note']);
  });
  it('says nothing when nobody answered', () => {
    expect(setupHeadsUp([{ sailing_experience: null, seasickness: null, dietary_note: null }])).toEqual([]);
  });
});

describe('hash routes with a query', () => {
  it('drops the query from the segments and reads it separately', () => {
    expect(parseRoute('/faq/wear/seasickness?from=setup')).toEqual(['faq', 'wear', 'seasickness']);
    expect(parseHashQuery('/faq/wear/seasickness?from=setup').get('from')).toBe('setup');
    expect(parseHashQuery('/faq').get('from')).toBeNull();
  });
});
