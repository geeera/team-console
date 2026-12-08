import { describe, expect, it } from 'vitest';
import { isLanguage, LANGUAGE_INFO, LANGUAGES, languageOfTag, REFERENCE_LANGUAGE } from './languages';

describe('languages', () => {
  it('describes every language and starts from the reference copy', () => {
    expect(Object.keys(LANGUAGE_INFO).sort()).toEqual([...LANGUAGES].sort());
    expect(isLanguage(REFERENCE_LANGUAGE)).toBe(true);
  });

  it.each([
    ['ru', 'ru'],
    ['RU-ua', 'ru'],
    ['en-US', 'en'],
    ['en', 'en'],
    ['ja-JP', undefined],
    ['', undefined],
    [undefined, undefined],
  ])('maps the tag %s to %s', (tag, expected) => {
    expect(languageOfTag(tag)).toBe(expected);
  });

  it('rejects what is not a shipped language', () => {
    expect(isLanguage('ja')).toBe(false);
    expect(isLanguage(42)).toBe(false);
  });
});
