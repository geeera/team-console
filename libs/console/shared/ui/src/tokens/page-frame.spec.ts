import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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

/** The declarations of the first rule whose selector list is exactly `selector`. */
function ruleOf(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  if (!match?.[1]) {
    throw new Error(`rule ${selector} is missing`);
  }
  return match[1];
}

describe('the one page frame (#1423 S2)', () => {
  const tokensCss = read('tokens.css');
  const baseCss = read('..', 'styles', 'base.css');

  it('declares the three page widths, the full one being the project space’s cap', () => {
    expect(tokenValue(tokensCss, 'page-w-full')).toBe('var(--page-max)');
    expect(tokenValue(tokensCss, 'page-w-wide')).toMatch(/^\d+px$/);
    expect(tokenValue(tokensCss, 'page-w-read')).toMatch(/^\d+px$/);
    const wide = Number.parseInt(tokenValue(tokensCss, 'page-w-wide'), 10);
    const read = Number.parseInt(tokenValue(tokensCss, 'page-w-read'), 10);
    const full = Number.parseInt(tokenValue(tokensCss, 'page-max'), 10);
    expect(read).toBeLessThan(wide);
    expect(wide).toBeLessThan(full);
  });

  it('keeps --log-max and --cards-max only as aliases of the page widths', () => {
    expect(tokenValue(tokensCss, 'log-max')).toBe('var(--page-w-read)');
    expect(tokenValue(tokensCss, 'cards-max')).toBe('var(--page-w-wide)');
  });

  it('.tc-page is the full frame by default; --wide and --read pick the narrower caps', () => {
    expect(ruleOf(baseCss, '.tc-page')).toMatch(/max-width: var\(--page-w-full\);/);
    expect(ruleOf(baseCss, '.tc-page')).toMatch(/width: 100%;/);
    expect(ruleOf(baseCss, '.tc-page--wide')).toMatch(/max-width: var\(--page-w-wide\);/);
    expect(ruleOf(baseCss, '.tc-page--read')).toMatch(/max-width: var\(--page-w-read\);/);
    expect(baseCss).not.toMatch(/\.tc-page--cards/);
    expect(baseCss).not.toMatch(/var\(--log-max\)|var\(--cards-max\)/);
  });

  it('.tc-grid fills the frame with as many --grid-min columns as fit, rows sharing their height', () => {
    expect(tokenValue(tokensCss, 'grid-min-tile')).toMatch(/^\d+px$/);
    expect(tokenValue(tokensCss, 'grid-min-card')).toBe('var(--card-min-w)');
    const grid = ruleOf(baseCss, '.tc-grid');
    expect(grid).toMatch(/--grid-min: var\(--grid-min-card\);/);
    expect(grid).toMatch(
      /grid-template-columns: repeat\(auto-fill, minmax\(min\(100%, var\(--grid-min\)\), 1fr\)\);/,
    );
    expect(grid).toMatch(/align-items: stretch;/);
    expect(grid).toMatch(/list-style: none;/);
    expect(ruleOf(baseCss, '.tc-grid--tile')).toMatch(/--grid-min: var\(--grid-min-tile\);/);
    expect(ruleOf(baseCss, '.tc-grid--fit')).toMatch(/repeat\(auto-fit,/);
  });
});
