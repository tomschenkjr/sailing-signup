import { describe, expect, it } from 'vitest';
import { parseHashQuery, parseRoute } from './router';

describe('parseRoute', () => {
  it('splits a path into segments', () => {
    expect(parseRoute('/sails/abc')).toEqual(['sails', 'abc']);
  });

  it('returns no segments for the root', () => {
    expect(parseRoute('/')).toEqual([]);
    expect(parseRoute('')).toEqual([]);
  });

  it('ignores empty segments from repeated or trailing slashes', () => {
    expect(parseRoute('//faq///boat/')).toEqual(['faq', 'boat']);
  });

  it('leaves the query out of the segments', () => {
    expect(parseRoute('/faq?from=setup')).toEqual(['faq']);
    expect(parseRoute('/faq/boat?a=b/c')).toEqual(['faq', 'boat']);
  });
});

describe('parseHashQuery', () => {
  it('reads the query after the first ?', () => {
    expect(parseHashQuery('/faq?from=setup').get('from')).toBe('setup');
  });

  it('is empty when there is no query', () => {
    expect([...parseHashQuery('/faq').keys()]).toEqual([]);
    expect([...parseHashQuery('').keys()]).toEqual([]);
  });

  it('reads several decoded parameters', () => {
    const q = parseHashQuery('/x?a=1&b=hello%20world');
    expect(q.get('a')).toBe('1');
    expect(q.get('b')).toBe('hello world');
  });
});
