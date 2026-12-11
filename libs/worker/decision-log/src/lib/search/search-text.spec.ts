import { describe, expect, it } from 'vitest';
import { DECISION_LOG_TERMS_MAX } from '@shared/contracts';
import { ftsQueryOf } from './fts-query';
import { SEARCH_TEXT_MAX, SEARCH_TOKEN_MAX, normaliseSearchText, searchTermsOf } from './search-text';

describe('searchTermsOf', () => {
  it('folds case and ё, and stems Russian words only', () => {
    expect(searchTermsOf('Решение про Ёлку, Storage decided')).toEqual([
      'решен',
      'про',
      'елк',
      'storage',
      'decided',
    ]);
  });

  it('agrees for the stored text and the query in another word form', () => {
    expect(searchTermsOf('решения')).toEqual(searchTermsOf('РЕШЕНИЕ'));
    expect(searchTermsOf('ёлку')).toEqual(searchTermsOf('елка'));
  });

  it('reads through invisibles and a decomposed letter', () => {
    expect(searchTermsOf('реш​ение')).toEqual(['решен']);
    expect(searchTermsOf('café')).toEqual(searchTermsOf('café'));
  });

  it('never indexes a redaction mark', () => {
    expect(searchTermsOf('token [redacted:github-token] here')).toEqual(['token', 'here']);
  });

  it('cuts a token at the bound and lists each term once', () => {
    const [long] = searchTermsOf('x'.repeat(200));
    expect(long).toHaveLength(SEARCH_TOKEN_MAX);
    expect(searchTermsOf('да да да')).toEqual(['да']);
  });
});

describe('normaliseSearchText', () => {
  it('joins the fields terms once, space-separated', () => {
    expect(normaliseSearchText(['Решение', 'решения принято', '1323', 'TC-1323'])).toBe(
      'решен принят 1323 tc',
    );
  });

  it('stays within the column bound', () => {
    const words = Array.from({ length: 3000 }, (_, index) => `word${index}`).join(' ');
    const text = normaliseSearchText([words]);
    expect(text.length).toBeLessThanOrEqual(SEARCH_TEXT_MAX);
    expect(text.endsWith(' ')).toBe(false);
  });
});

describe('ftsQueryOf', () => {
  it('quotes every term and joins them as AND', () => {
    expect(ftsQueryOf('решения storage')).toEqual({
      kind: 'match',
      query: '"решен" "storage"',
      terms: ['решен', 'storage'],
    });
  });

  it('keeps no operator: OR, NOT, NEAR, * and ( are words or nothing', () => {
    expect(ftsQueryOf('хранилище OR елка')).toMatchObject({ query: '"хранилищ" "or" "елк"' });
    expect(ftsQueryOf('NOT NEAR(a b)')).toMatchObject({ query: '"not" "near" "a" "b"' });
    expect(ftsQueryOf('*')).toEqual({ kind: 'none' });
    expect(ftsQueryOf('"')).toEqual({ kind: 'none' });
    expect(ftsQueryOf('   ')).toEqual({ kind: 'none' });
  });

  it('refuses a query past its bounds', () => {
    expect(ftsQueryOf('я'.repeat(201))).toEqual({ kind: 'too-long' });
    const many = Array.from({ length: DECISION_LOG_TERMS_MAX + 1 }, (_, index) => `w${index}`).join(' ');
    expect(ftsQueryOf(many)).toEqual({ kind: 'too-many-terms' });
  });
});
