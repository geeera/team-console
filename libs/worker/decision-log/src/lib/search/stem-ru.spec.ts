import { describe, expect, it } from 'vitest';
import vectors from '../../../fixtures/stem-ru.json';
import { stemRu } from './stem-ru';

describe('stemRu (Snowball vectors)', () => {
  it('has enough vectors to cover every step', () => {
    expect(vectors.pairs.length).toBeGreaterThanOrEqual(80);
  });

  it.each(vectors.pairs.map(([word = '', stem = '']) => [word, stem] as const))('%s → %s', (word, stem) => {
    expect(stemRu(word)).toBe(stem);
  });
});

describe('stemRu word forms', () => {
  it.each([
    [['решение', 'решения', 'решении', 'решением', 'решений'], 'решен'],
    [['хранилище', 'хранилища', 'хранилищем'], 'хранилищ'],
    [['принять', 'приняли', 'принял'], 'приня'],
  ])('folds %j to one stem', (words, stem) => {
    expect(words.map(stemRu)).toEqual(words.map(() => stem));
  });

  it('folds ё as е', () => {
    expect(stemRu('ёлка')).toBe(stemRu('елка'));
    expect(stemRu('ёлку')).toBe(stemRu('елка'));
  });

  it('returns ASCII, mixed-script and upper-case words unchanged', () => {
    for (const word of ['decided', 'storage', 'r2', 'тестtest', 'Решение', '1323', '']) {
      expect(stemRu(word)).toBe(word);
    }
  });
});
