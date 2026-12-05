import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BREAKPOINTS } from './breakpoints';

const HERE = dirname(fileURLToPath(import.meta.url));

// The Analog plugin turns a `?raw` css import into an empty string, so the files are read directly
// (same approach as breakpoints.spec.ts).
function read(...segments: string[]): string {
  return readFileSync(join(HERE, ...segments), 'utf8');
}

function tokenValue(css: string, name: string): string {
  const match = new RegExp(`--${name}:\\s*([^;]+);`).exec(css);
  if (!match?.[1]) {
    throw new Error(`token --${name} is missing`);
  }
  return match[1].trim();
}

describe('tap targets — UX spec §5, 44px on the phone (#124 item 4)', () => {
  const tokensCss = read('tokens.css');

  it('390px (iPhone) falls inside the phone breakpoint the tap-target rules key off', () => {
    const phoneMax = Number.parseFloat(tokenValue(tokensCss, 'bp-phone-max'));
    expect(390).toBeLessThan(phoneMax);
    expect(BREAKPOINTS.phone).toBe(`(max-width: ${tokenValue(tokensCss, 'bp-phone-max')})`);
  });

  it('on touch every control height is the 44px target, the sm size included (#1145)', () => {
    expect(tokenValue(tokensCss, 'control-h-touch')).toBe('44px');
    const touch = /@media \(pointer: coarse\), \(max-width: 519\.98px\) \{\s*:root \{([^}]*)\}/.exec(
      tokensCss,
    );
    expect(touch?.[1]).toMatch(/--control-h: var\(--control-h-touch\);/);
    expect(touch?.[1]).toMatch(/--control-h-sm: var\(--control-h-touch\);/);
  });

  it('a Mac keeps one denser height for every control, icon buttons included (#1145)', () => {
    expect(tokenValue(tokensCss, 'control-h')).toBe('36px');
    expect(tokenValue(tokensCss, 'control-h-sm')).toBe('28px');
    expect(tokenValue(tokensCss, 'icon-button-size')).toBe('var(--control-h)');
    expect(read('..', 'lib', 'button', 'icon-button.css')).toMatch(/height: var\(--icon-button-size\);/);
  });

  it('a text field pads one line of text to exactly the control height, either density (#1145)', () => {
    expect(tokenValue(tokensCss, 'input-pad-y')).toContain(
      '(var(--control-h) - var(--fs-input) * var(--lh-snug)) / 2',
    );
    expect(read('..', 'lib', 'field', 'field.css')).toMatch(
      /padding: var\(--input-pad-y\) var\(--space-3\);/,
    );
  });

  it('the shared .tc-tap-target utility holds a plain link or button to 44px on the phone', () => {
    const css = read('..', 'styles', 'base.css');
    // `!important`: it must win over a page's own component-scoped rule regardless of specificity.
    expect(css).toMatch(
      /@media \(max-width: 519\.98px\) \{[\s\S]*?\.tc-tap-target \{\s*min-height: var\(--control-h-touch\) !important;/,
    );
  });
});
