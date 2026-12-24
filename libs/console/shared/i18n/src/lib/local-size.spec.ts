import { localSizeOf } from './local-size';

const plain = (text: string): string => text.replace(/\s/g, ' ');

describe('localSizeOf', () => {
  it.each([
    [1, 'ru', '1 Б'],
    [1_400_000, 'ru', '1,4 МБ'],
    [2_000_000_000, 'ru', '2 ГБ'],
    [200_000_000, 'ru', '200 МБ'],
    [1_400_000, 'en', '1.4 MB'],
    [14_600, 'en', '15 kB'],
    [999_700, 'en', '1 MB'],
  ])('writes %d bytes in %s as %s', (bytes, lang, text) => {
    expect(plain(localSizeOf(bytes, lang))).toBe(text);
  });

  it.each([Number.NaN, -1, Number.POSITIVE_INFINITY])('writes nothing for %d', (bytes) => {
    expect(localSizeOf(bytes, 'ru')).toBe('');
  });
});
