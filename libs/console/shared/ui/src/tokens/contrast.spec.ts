import { blend, contrast } from './contrast';

describe('contrast', () => {
  it('gives 21:1 for black on white, in either order', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21);
    expect(contrast('#FFFFFF', '#000000')).toBeCloseTo(21);
  });

  it('gives 1:1 for a colour on itself', () => {
    expect(contrast('#3e6a48', '#3e6a48')).toBe(1);
  });

  it('matches a known AA boundary pair', () => {
    expect(contrast('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
  });

  it('refuses anything but #rrggbb', () => {
    expect(() => contrast('rgb(0, 0, 0)', '#ffffff')).toThrow('not a #rrggbb colour');
  });
});

describe('blend', () => {
  it('keeps the bottom colour at 0 and the top colour at 1', () => {
    expect(blend('#ff8000', '#102030', 0)).toBe('#102030');
    expect(blend('#ff8000', '#102030', 1)).toBe('#ff8000');
  });

  it('mixes each channel by the opacity', () => {
    expect(blend('#ffffff', '#000000', 0.5)).toBe('#808080');
    expect(blend('#c86400', '#000000', 0.1)).toBe('#140a00');
  });

  it.each([-0.1, 1.1, Number.NaN])('refuses an opacity of %s', (opacity) => {
    expect(() => blend('#ffffff', '#000000', opacity)).toThrow('outside 0..1');
  });
});
