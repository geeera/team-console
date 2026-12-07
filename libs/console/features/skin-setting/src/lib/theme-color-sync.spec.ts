import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TestBed } from '@angular/core/testing';
import { SKIN_ATTRIBUTE } from './skin-applier';
import { syncThemeColor, ThemeColorSync } from './theme-color-sync';

// The real token sheet, so the expected colours below are the ones the app paints with.
const tokens = readFileSync(join(__dirname, '../../../../shared/ui/src/tokens/tokens.css'), 'utf8');

/** The first literal colour of `name` after `selector {`; the named palettes are declared once, so it is the one. */
function tokenValue(selector: string, name: string): string {
  const after = tokens.slice(tokens.indexOf(`${selector} {`));
  const value = new RegExp(`${name}: (#[0-9a-f]{6});`).exec(after)?.[1];
  if (value === undefined) {
    throw new Error(`${name} is missing after ${selector}`);
  }
  return value;
}

const PAPER_LIGHT = tokenValue(`[data-theme='light']`, '--bg');
const PAPER_DARK = tokenValue(`[data-theme='dark']`, '--bg');
const PULT_DAY = tokenValue(':root', '--pult-day-bg');
const NIGHT = tokenValue(':root', '--night-bg');

const root = document.documentElement;

function meta(scheme: 'light' | 'dark'): HTMLMetaElement {
  const tag = document.head.querySelector<HTMLMetaElement>(`meta[media="(prefers-color-scheme: ${scheme})"]`);
  if (tag === null) {
    throw new Error(`no theme-color for ${scheme}`);
  }
  return tag;
}

const colours = () => [meta('light').content, meta('dark').content];

beforeEach(() => {
  const style = document.createElement('style');
  style.textContent = tokens;
  document.head.append(style);
  for (const scheme of ['light', 'dark']) {
    const tag = document.createElement('meta');
    tag.setAttribute('name', 'theme-color');
    tag.setAttribute('media', `(prefers-color-scheme: ${scheme})`);
    tag.content = 'unset';
    document.head.append(tag);
  }
});

afterEach(() => {
  document.head.replaceChildren();
  root.removeAttribute(SKIN_ATTRIBUTE);
  root.removeAttribute('data-theme');
});

describe('syncThemeColor', () => {
  it('gives each scheme Paper Desk’s page colour by default', () => {
    syncThemeColor(document);
    expect(colours()).toEqual([PAPER_LIGHT, PAPER_DARK]);
  });

  it('gives each scheme «Пульт»’s day and night colours under the skin', () => {
    root.setAttribute(SKIN_ATTRIBUTE, 'pult');
    syncThemeColor(document);
    expect(colours()).toEqual([PULT_DAY, NIGHT]);
  });

  it('puts the forced scheme on both tags, whatever the OS says', () => {
    root.setAttribute(SKIN_ATTRIBUTE, 'pult');
    root.setAttribute('data-theme', 'dark');
    syncThemeColor(document);
    expect(colours()).toEqual([NIGHT, NIGHT]);

    root.removeAttribute(SKIN_ATTRIBUTE);
    root.setAttribute('data-theme', 'light');
    syncThemeColor(document);
    expect(colours()).toEqual([PAPER_LIGHT, PAPER_LIGHT]);
  });

  it('leaves the tags alone while the token sheet is not loaded', () => {
    document.head.querySelector('style')?.remove();
    syncThemeColor(document);
    expect(colours()).toEqual(['unset', 'unset']);
  });

  it('leaves no probe behind', () => {
    syncThemeColor(document);
    expect(document.querySelector('[data-theme]')).toBeNull();
  });
});

describe('ThemeColorSync', () => {
  it('follows the skin and a forced theme as they change on <html>', async () => {
    TestBed.inject(ThemeColorSync);
    expect(colours()).toEqual([PAPER_LIGHT, PAPER_DARK]);

    root.setAttribute(SKIN_ATTRIBUTE, 'pult');
    await vi.waitFor(() => expect(colours()).toEqual([PULT_DAY, NIGHT]));

    root.setAttribute('data-theme', 'light');
    await vi.waitFor(() => expect(colours()).toEqual([PULT_DAY, PULT_DAY]));

    root.removeAttribute(SKIN_ATTRIBUTE);
    root.removeAttribute('data-theme');
    await vi.waitFor(() => expect(colours()).toEqual([PAPER_LIGHT, PAPER_DARK]));
  });
});
