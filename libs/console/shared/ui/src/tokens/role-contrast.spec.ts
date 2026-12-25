import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contrast } from '../testing';

const HERE = dirname(fileURLToPath(import.meta.url));

type Tokens = Record<string, string>;
const LIGHT = ":root,\n[data-theme='light']";
const DARK = "[data-theme='dark']";
const DARK_AUTO = ":root:not([data-theme='light'])";
const ROOT = ':root';

/** The custom properties each theme selector declares, merged across the file (hex values only matter here). */
function declarations(): Record<string, Tokens> {
  const css = readFileSync(join(HERE, 'tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const bySelector: Record<string, Tokens> = {};
  for (const [, selector = '', body = ''] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const key = selector.trim();
    if (![LIGHT, DARK, DARK_AUTO, ROOT].includes(key)) {
      continue;
    }
    for (const [, name = '', value = ''] of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
      (bySelector[key] ??= {})[name] = value.trim();
    }
  }
  return bySelector;
}

const ROLES = ['intake', 'plan', 'build', 'check', 'guard', 'ship'] as const;
const decl = declarations();
const light = decl[LIGHT] ?? {};
const dark = { ...light, ...decl[DARK] };
const darkAuto = { ...light, ...decl[DARK_AUTO] };

function value(tokens: Tokens, name: string): string {
  const hex = tokens[`--${name}`];
  if (hex === undefined || !/^#[0-9a-f]{6}$/i.test(hex)) {
    throw new Error(`--${name} is not a #rrggbb token (got ${hex})`);
  }
  return hex;
}

// The contrast table of the #781 design (approved 2026-12-03).
describe('role and night tokens — contrast', () => {
  describe.each([
    ['light', light],
    ['dark', dark],
    ['dark by prefers-color-scheme', darkAuto],
  ])('--role-* in %s', (_theme, tokens) => {
    it.each(ROLES.flatMap((role) => ['surface', 'surface-2', 'bg-sunken'].map((on) => [role, on] as const)))(
      '--role-%s reads at 4.5:1 on --%s',
      (role, on) => {
        expect(contrast(value(tokens, `role-${role}`), value(tokens, on))).toBeGreaterThanOrEqual(4.5);
      },
    );
  });

  // #1423 S3: a self-drawn checkbox or radio has no text to identify it, so its edge is held to WCAG 1.4.11.
  describe.each([
    ['light', light],
    ['dark', dark],
    ['dark by prefers-color-scheme', darkAuto],
  ])('--control-edge in %s', (_theme, tokens) => {
    it.each(['surface', 'surface-2', 'bg'])('holds 3:1 on --%s', (on) => {
      expect(contrast(value(tokens, 'control-edge'), value(tokens, on))).toBeGreaterThanOrEqual(3);
    });

    it('a focused input’s edge differs from it by 3:1 (#1642)', () => {
      expect(contrast(value(tokens, 'text'), value(tokens, 'control-edge'))).toBeGreaterThanOrEqual(3);
    });
  });

  it('gives both dark selectors the same role hues', () => {
    for (const role of ROLES) {
      expect(darkAuto[`--role-${role}`]).toBe(dark[`--role-${role}`]);
    }
  });

  describe('--night-*, the same in both themes', () => {
    const night = decl[ROOT] ?? {};

    it.each(
      [...ROLES, 'text', 'text-2'].flatMap((name) => ['surface', 'bg'].map((on) => [name, on] as const)),
    )('--night-%s reads at 4.5:1 on --night-%s', (name, on) => {
      expect(contrast(value(night, `night-${name}`), value(night, `night-${on}`))).toBeGreaterThanOrEqual(
        4.5,
      );
    });

    it.each(['surface', 'bg'])('--night-border-strong holds 3:1 on --night-%s', (on) => {
      expect(
        contrast(value(night, 'night-border-strong'), value(night, `night-${on}`)),
      ).toBeGreaterThanOrEqual(3);
    });

    it('does not redefine --night-* per theme', () => {
      expect(Object.keys(decl[DARK] ?? {}).filter((name) => name.startsWith('--night-'))).toEqual([]);
      expect(Object.keys(decl[DARK_AUTO] ?? {}).filter((name) => name.startsWith('--night-'))).toEqual([]);
    });
  });
});
