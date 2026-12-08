/**
 * Colour math for the token contrast specs. Colours are `#rrggbb`; read the tokens from tokens.css, never copy them.
 */

function channels(color: string): number[] {
  if (!/^#[0-9a-f]{6}$/i.test(color)) {
    throw new Error(`${color} is not a #rrggbb colour`);
  }
  return [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16));
}

function luminance(color: string): number {
  const [r = 0, g = 0, b = 0] = channels(color).map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x contrast ratio of two colours. */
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
