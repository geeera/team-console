/** Minimum tap-target size (WCAG 2.5.5 / platform guidance), shared by every tap-target assertion. */
export const MIN_TAP_PX = 44;

/** #1145: a control's height with a fine pointer (a Mac); touch keeps `MIN_TAP_PX`. Equals `--control-h` there. */
export const CONTROL_PX_FINE = 36;

/** The control height a spec expects: the tap target on touch, the denser Mac height otherwise. */
export function controlPxFor(isTouch: boolean): number {
  return isTouch ? MIN_TAP_PX : CONTROL_PX_FINE;
}

/**
 * Playwright's `boundingBox()` returns fractional layout values, so a target that is exactly `MIN_TAP_PX` by CSS
 * can come back a few thousandths of a pixel short (#227) — e.g. `43.99998...`. `EPSILON_PX` absorbs only that
 * float noise; a real shortfall (43.99 px and below) still fails `meetsMinTap`. Exported for every other
 * `boundingBox()` size assertion that hits the same sub-pixel rounding (#1534, #1540), not only tap targets.
 */
export const EPSILON_PX = 0.01;

/** `true` when `value` is at least `min` once sub-pixel float noise from `boundingBox()` is absorbed. */
export function meetsMinTap(value: number | undefined, min: number = MIN_TAP_PX): boolean {
  return (value ?? 0) >= min - EPSILON_PX;
}
