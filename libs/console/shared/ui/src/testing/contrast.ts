/**
 * WCAG colour math for contrast checks in specs and e2e. Takes `#rrggbb` (tokens read from tokens.css, never copied)
 * or an opaque computed `rgb(…)` / `rgba(…, 1)` (what `getComputedStyle` returns in the browser).
 */

const HEX = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;
const RGB = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i;

function channels(color: string): [number, number, number] {
  const hex = HEX.exec(color);
  if (hex) {
    return [hex[1], hex[2], hex[3]].map((pair) => Number.parseInt(pair ?? '', 16)) as [
      number,
      number,
      number,
    ];
  }
  const rgb = RGB.exec(color.trim());
  if (rgb) {
    // A translucent colour has no contrast of its own: it depends on what lies under it, so the caller must blend.
    if (rgb[4] !== undefined && Number(rgb[4]) !== 1) {
      throw new Error(`${color} is not opaque; blend it over its ground first`);
    }
    const values = [rgb[1], rgb[2], rgb[3]].map(Number) as [number, number, number];
    if (values.some((channel) => channel > 255)) {
      throw new Error(`${color} has a channel above 255`);
    }
    return values;
  }
  throw new Error(`${color} is not a #rrggbb or opaque rgb() colour`);
}

/** WCAG 2.x relative luminance, 0 (black) to 1 (white). */
export function luminance(color: string): number {
  const [r, g, b] = channels(color).map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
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
  const under = channels(bottom);
  const mixed = channels(top).map((channel, i) =>
    Math.round(channel * opacity + (under[i] ?? 0) * (1 - opacity)),
  );
  return `#${mixed.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}
