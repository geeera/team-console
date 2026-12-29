import { boundedPlainText, CUT_MARK, plainLineOf } from './bounded-text';

const point = (code: number): string => String.fromCodePoint(code);
const codePointsOf = (text: string): number => Array.from(text).length;
const hasLoneSurrogate = (text: string): boolean => /\p{Cs}/u.test(text);

describe('boundedPlainText', () => {
  it('answers null for nothing visible', () => {
    expect(boundedPlainText('', 1000)).toBeNull();
    expect(boundedPlainText(' \n\n\t\n', 1000)).toBeNull();
    expect(boundedPlainText(`${point(0x200b)}${point(0x202e)}\n${point(0x3164)}`, 1000)).toBeNull();
  });

  it('keeps plain text and its newlines as written', () => {
    expect(boundedPlainText('The board opens faster.\nNo other change.', 1000)).toEqual({
      text: 'The board opens faster.\nNo other change.',
      truncated: false,
    });
  });

  it('removes a right-to-left override and the other bidi controls', () => {
    const [rlo, pdf, lri, pdi, lrm] = [0x202e, 0x202c, 0x2066, 0x2069, 0x200e].map(point);
    expect(boundedPlainText(`Pay ${rlo}gpj.exe${pdf} ${lri}now${pdi}${lrm}`, 1000)?.text).toBe(
      'Pay gpj.exe now',
    );
  });

  it('removes zero-width characters, a ZWJ outside an emoji sequence among them, and keeps the sequence', () => {
    const [zwsp, zwnj, zwj, wj, bom] = [0x200b, 0x200c, 0x200d, 0x2060, 0xfeff].map(point);
    expect(boundedPlainText(`${bom}Ap${zwsp}pr${zwj}ove${zwnj}d${wj}`, 1000)?.text).toBe('Approved');
    const family = `👨${zwj}👩${zwj}👧`;
    const rainbow = `🏳️${zwj}🌈`;
    const tone = `🧑🏽${zwj}💻`;
    expect(boundedPlainText(`${family} ${rainbow} ${tone} a${zwj}👍`, 1000)?.text).toBe(
      `${family} ${rainbow} ${tone} a👍`,
    );
  });

  it('removes other format characters, controls and lone surrogates; a tab is a space, CR a newline', () => {
    const text = `a${point(0x00ad)}b${point(0x061c)}c${point(0x07)}d${point(0x9f)}e\tf\r\ng\rh${point(0x2028)}i${'\ud800'}j${point(0xe0041)}`;
    expect(boundedPlainText(text, 1000)?.text).toBe('abcde f\ng\nh\nij');
  });

  it('collapses runs of blank lines and drops them at either end, with trailing blanks', () => {
    expect(boundedPlainText('\n\n  \nOne  \n\n\n \n\nTwo\t\n\n', 1000)?.text).toBe('One\n\nTwo');
  });

  it('keeps Markdown, HTML and URLs as characters', () => {
    const text =
      '<script>alert(1)</script> [x](javascript:alert(1)) ![i](https://e.test/i.png) https://e.test';
    expect(boundedPlainText(text, 1000)?.text).toBe(text);
  });

  it('cuts 5,000 characters to 1,000 code points, the last the cut mark', () => {
    const result = boundedPlainText('a'.repeat(5000), 1000);
    expect(result?.truncated).toBe(true);
    expect(codePointsOf(result?.text ?? '')).toBe(1000);
    expect(result?.text.endsWith(`a${CUT_MARK}`)).toBe(true);
  });

  it('keeps exactly the limit whole', () => {
    expect(boundedPlainText('b'.repeat(1000), 1000)).toEqual({ text: 'b'.repeat(1000), truncated: false });
  });

  it('never splits a surrogate pair or an emoji sequence at the cut', () => {
    const astral = boundedPlainText(`${'a'.repeat(998)}😀😀😀`, 1000);
    expect(astral?.text).toBe(`${'a'.repeat(998)}😀${CUT_MARK}`);
    expect(hasLoneSurrogate(astral?.text ?? '')).toBe(false);

    const toned = boundedPlainText(`${'a'.repeat(998)}👍🏽 and more`, 1000);
    expect(toned?.text).toBe(`${'a'.repeat(998)}${CUT_MARK}`);

    const family = `👨${point(0x200d)}👩${point(0x200d)}👧`;
    const cut = boundedPlainText(`${'a'.repeat(995)}${family}${family}`, 1000);
    expect(cut?.text).toBe(`${'a'.repeat(995)}${CUT_MARK}`);
    expect(codePointsOf(cut?.text ?? '')).toBeLessThanOrEqual(1000);
  });

  it('cuts one cluster longer than the limit by code points', () => {
    const result = boundedPlainText(`e${point(0x301).repeat(2000)}`, 1000);
    expect(codePointsOf(result?.text ?? '')).toBe(1000);
    expect(result?.truncated).toBe(true);
  });

  it('costs the same per character for long runs of selectors, skin tones and joiners', () => {
    const run = 32_000;
    for (const modifier of [0xfe0f, 0x1f3fb]) {
      const text = `${point(0x1f600)}${point(modifier).repeat(run)}${point(0x200d).repeat(run)}`;
      const startedAt = performance.now();
      expect(boundedPlainText(text, 1000)?.truncated).toBe(true);
      // Linear work takes a few milliseconds; the bound only has to tell it from work that grows with the square.
      expect(performance.now() - startedAt).toBeLessThan(500);
    }
  });

  it('refuses a limit with no room for the cut mark', () => {
    expect(() => boundedPlainText('x', 1)).toThrow(RangeError);
  });
});

describe('plainLineOf', () => {
  it('makes one line of every kind of break and run of spaces', () => {
    expect(plainLineOf('  lint\r\n\t and\u2028 test\n', 50)).toBe(' lint and test');
  });

  it('removes what a reader would not see', () => {
    expect(plainLineOf('li\u200Bnt\u202E', 50)).toBe('lint');
  });

  it('cuts at the limit and says so', () => {
    expect(plainLineOf('abcdef', 4)).toBe(`abc${CUT_MARK}`);
  });

  it('is empty when nothing visible is left', () => {
    expect(plainLineOf('\n \u200B', 50)).toBe('');
  });
});
