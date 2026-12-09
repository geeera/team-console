/**
 * WCAG colour math for contrast checks in specs and e2e. Takes `#rrggbb` (tokens read from tokens.css, never copied)
 * or an opaque computed `rgb(…)` / `rgba(…, 1)` (what `getComputedStyle` returns in the browser).
 */

const HEX = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;
const RGB = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i;

type Rgb = readonly [r: number, g: number, b: number];

/** The three channel groups a colour pattern captured; a missing group is a bug in the pattern, not in the input. */
function rgbOf(match: RegExpExecArray, parse: (raw: string) => number): Rgb {
  const [, r, g, b] = match;
  if (r === undefined || g === undefined || b === undefined) {
    throw new Error(`${match.input} matched without three channels`);
  }
  return [parse(r), parse(g), parse(b)];
}

function channels(color: string): Rgb {
  const hex = HEX.exec(color);
  if (hex) {
    return rgbOf(hex, (pair) => Number.parseInt(pair, 16));
  }
  const rgb = RGB.exec(color.trim());
  if (rgb) {
    // A translucent colour has no contrast of its own: it depends on what lies under it, so the caller must blend.
    if (rgb[4] !== undefined && Number(rgb[4]) !== 1) {
      throw new Error(`${color} is not opaque; blend it over its ground first`);
    }
    const values = rgbOf(rgb, Number);
    if (values.some((channel) => channel > 255)) {
      throw new Error(`${color} has a channel above 255`);
    }
    return values;
  }
  throw new Error(`${color} is not a #rrggbb or opaque rgb() colour`);
}

/** sRGB channel (0..255) to linear light, per WCAG 2.x. */
function linear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG 2.x relative luminance, 0 (black) to 1 (white). */
export function luminance(color: string): number {
  const [r, g, b] = channels(color);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** WCAG 2.x contrast ratio of two colours, 1 to 21; the order of the arguments does not matter. */
export function contrast(a: string, b: string): number {
  const [hi = 0, lo = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The colour a browser paints for `top` at `opacity` over an opaque `bottom`: source-over on the sRGB channels. */
export function blend(top: string, bottom: string, opacity: number): string {
  if (!(opacity >= 0 && opacity <= 1)) {
    throw new Error(`opacity ${String(opacity)} is outside 0..1`);
  }
  const [tr, tg, tb] = channels(top);
  const [br, bg, bb] = channels(bottom);
  const mix = (over: number, under: number): number => Math.round(over * opacity + under * (1 - opacity));
  const mixed = [mix(tr, br), mix(tg, bg), mix(tb, bb)];
  return `#${mixed.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}
