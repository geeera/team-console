import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTROL_PX_FINE, MIN_TAP_PX, controlPxFor, meetsMinTap } from './tap-target';

describe('meetsMinTap', () => {
  it('passes at exactly the minimum', () => {
    expect(meetsMinTap(MIN_TAP_PX)).toBe(true);
  });

  it('passes on the float noise boundingBox() introduces', () => {
    expect(meetsMinTap(43.99999)).toBe(true);
  });

  it('fails a real shortfall just below the epsilon', () => {
    expect(meetsMinTap(43.98)).toBe(false);
  });

  it('fails a visibly undersized target', () => {
    expect(meetsMinTap(43.5)).toBe(false);
  });

  it('fails when boundingBox() returned nothing', () => {
    expect(meetsMinTap(undefined)).toBe(false);
  });
});

describe('controlPxFor (#1145)', () => {
  it('is the 44px tap target on touch', () => {
    expect(controlPxFor(true)).toBe(MIN_TAP_PX);
  });

  it('stays equal to the tokens it stands for', () => {
    const tokens = readFileSync(
      join(import.meta.dirname, '../../../../libs/console/shared/ui/src/tokens/tokens.css'),
      'utf8',
    );
    expect(tokens).toMatch(new RegExp(`--control-h: ${String(CONTROL_PX_FINE)}px;`));
    expect(tokens).toMatch(new RegExp(`--control-h-touch: ${String(MIN_TAP_PX)}px;`));
  });

  it('is the denser Mac height with a fine pointer', () => {
    expect(controlPxFor(false)).toBe(CONTROL_PX_FINE);
    expect(meetsMinTap(36, controlPxFor(false))).toBe(true);
  });
});
