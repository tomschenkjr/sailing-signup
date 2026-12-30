import { describe, expect, it } from 'vitest';
import { EVENT_FAQ, FAQ_SECTIONS, faqHref } from './faq';

describe('faqHref', () => {
  it('links to a section', () => {
    expect(faqHref('boat')).toBe('#/faq/boat');
  });

  it('links to an anchor within a section', () => {
    expect(faqHref('dock', 'parking')).toBe('#/faq/dock/parking');
  });

  it('encodes special characters', () => {
    expect(faqHref('a b', 'c/d')).toBe('#/faq/a%20b/c%2Fd');
  });
});

describe('FAQ content', () => {
  it('has unique section ids', () => {
    const ids = FAQ_SECTIONS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('gives every special event a summary and tips', () => {
    for (const faq of Object.values(EVENT_FAQ)) {
      expect(faq.summary).not.toBe('');
      expect(faq.tips.length).toBeGreaterThan(0);
    }
  });
});
