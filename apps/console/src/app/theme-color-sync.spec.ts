import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TestBed } from '@angular/core/testing';
import { syncThemeColor, ThemeColorSync } from './theme-color-sync';

// The real token sheet, so the expected colours below are the ones the app paints with.
const tokens = readFileSync(
  join(import.meta.dirname, '../../../../libs/console/shared/ui/src/tokens/tokens.css'),
  'utf8',
);

/** The first literal colour of `name` after `selector {`; each scheme declares its page colour once there. */
function tokenValue(selector: string, name: string): string {
  const after = tokens.slice(tokens.indexOf(`${selector} {`));
  const value = new RegExp(`${name}: (#[0-9a-f]{6});`).exec(after)?.[1];
  if (value === undefined) {
    throw new Error(`${name} is missing after ${selector}`);
  }
  return value;
}

const LIGHT = tokenValue(`[data-theme='light']`, '--bg');
const DARK = tokenValue(`[data-theme='dark']`, '--bg');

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
  root.removeAttribute('data-theme');
});

describe('syncThemeColor', () => {
  it('gives each scheme its page colour', () => {
    expect(LIGHT).not.toBe(DARK);
    syncThemeColor(document);
    expect(colours()).toEqual([LIGHT, DARK]);
  });

  it('puts the forced scheme on both tags, whatever the OS says', () => {
    root.setAttribute('data-theme', 'dark');
    syncThemeColor(document);
    expect(colours()).toEqual([DARK, DARK]);

    root.setAttribute('data-theme', 'light');
    syncThemeColor(document);
    expect(colours()).toEqual([LIGHT, LIGHT]);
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
  it('follows a forced theme as it changes on <html>', async () => {
    TestBed.inject(ThemeColorSync);
    expect(colours()).toEqual([LIGHT, DARK]);

    root.setAttribute('data-theme', 'light');
    await vi.waitFor(() => expect(colours()).toEqual([LIGHT, LIGHT]));

    root.removeAttribute('data-theme');
    await vi.waitFor(() => expect(colours()).toEqual([LIGHT, DARK]));
  });
});
