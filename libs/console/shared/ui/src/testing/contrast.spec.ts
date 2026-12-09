import { blend, contrast, luminance } from './contrast';

describe('luminance', () => {
  it('is 0 for black and 1 for white', () => {
    expect(luminance('#000000')).toBe(0);
    expect(luminance('#ffffff')).toBe(1);
  });

  it('weighs green above red above blue', () => {
    expect(luminance('#00ff00')).toBeCloseTo(0.7152, 4);
    expect(luminance('#ff0000')).toBeCloseTo(0.2126, 4);
    expect(luminance('#0000ff')).toBeCloseTo(0.0722, 4);
  });
});

describe('contrast', () => {
  it('is 21 for black on white and 1 for a colour on itself', () => {
    expect(contrast('#000000', '#ffffff')).toBe(21);
    expect(contrast('#767676', '#767676')).toBe(1);
  });

  it('does not depend on the order of the colours', () => {
    expect(contrast('#ffffff', '#000000')).toBe(contrast('#000000', '#ffffff'));
    expect(contrast('#FFFFFF', '#000000')).toBe(21);
  });

  // Reference values of the WebAIM contrast checker.
  it.each([
    ['#767676', '#ffffff', 4.54],
    ['#777777', '#ffffff', 4.48],
    ['#0000ff', '#ffffff', 8.59],
    ['#ff0000', '#ffffff', 4.0],
  ])('%s on %s is %s:1', (fg, bg, ratio) => {
    expect(contrast(fg, bg)).toBeCloseTo(ratio, 2);
  });

  it('reads the computed colours a browser returns', () => {
    expect(contrast('rgb(0, 0, 0)', 'rgb(255, 255, 255)')).toBe(21);
    expect(contrast('rgba(118, 118, 118, 1)', '#ffffff')).toBeCloseTo(4.54, 2);
    expect(contrast('RGB(0,0,255)', '#ffffff')).toBeCloseTo(8.59, 2);
  });

  it.each(['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0.5)'])('refuses the translucent %s', (color) => {
    expect(() => contrast(color, '#ffffff')).toThrow(/not opaque/);
  });

  it.each(['#fff', 'red', 'oklab(0.5 0 0)', 'rgb(256, 0, 0)', ''])('refuses %j', (color) => {
    expect(() => contrast(color, '#ffffff')).toThrow();
  });
});

describe('blend', () => {
  it('returns the top colour at full opacity and the bottom one at none', () => {
    expect(blend('#336699', '#ffffff', 1)).toBe('#336699');
    expect(blend('#336699', '#ffffff', 0)).toBe('#ffffff');
  });

  it('mixes the channels source-over', () => {
    expect(blend('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(blend('#c86400', '#000000', 0.1)).toBe('#140a00');
  });

  it.each([-0.1, 1.1, Number.NaN])('refuses opacity %s', (opacity) => {
    expect(() => blend('#000000', '#ffffff', opacity)).toThrow(/outside 0\.\.1/);
  });
});
