import { truncateText } from './truncate-text';

describe('truncateText', () => {
  it('counts code points and never splits a surrogate pair', () => {
    expect(truncateText('😀😀😀', 3)).toBe('😀😀😀');
    expect(truncateText('😀😀😀', 2)).toBe('😀😀…');
  });
});
