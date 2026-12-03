import {
  DESIGN_COMPONENTS,
  designComponentSpecOf,
  isDesignComponentName,
  type DesignComponentName,
} from './design-registry';

const names = Object.keys(DESIGN_COMPONENTS) as DesignComponentName[];

describe('DESIGN_COMPONENTS', () => {
  it.each(names)('%s declares well-formed props', (name) => {
    for (const spec of Object.values(designComponentSpecOf(name).props)) {
      if (spec.kind === 'enum') {
        expect(spec.options.length).toBeGreaterThan(0);
        expect(new Set(spec.options).size).toBe(spec.options.length);
      }
      if (spec.kind === 'number') expect(spec.min).toBeLessThanOrEqual(spec.max);
      if (spec.kind === 'text' && spec.maxLength !== undefined) expect(spec.maxLength).toBeGreaterThan(0);
    }
  });

  it.each(names)('%s names its slots once each', (name) => {
    const { slots } = designComponentSpecOf(name);
    expect(new Set(slots).size).toBe(slots.length);
    for (const slot of slots) expect(slot).toMatch(/^[a-z][a-z-]*$/);
  });

  it.each(names)('%s names its tokens as custom properties', (name) => {
    for (const token of designComponentSpecOf(name).tokens) expect(token).toMatch(/^--[a-z0-9-]+$/);
  });

  it('knows its own names only', () => {
    expect(names.every(isDesignComponentName)).toBe(true);
    for (const value of ['toString', '__proto__', 'hasOwnProperty', 'button', '', 1, null]) {
      expect(isDesignComponentName(value)).toBe(false);
    }
  });
});
