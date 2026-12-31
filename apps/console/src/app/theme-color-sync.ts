import { DOCUMENT } from '@angular/common';
import { DestroyRef, inject, Injectable } from '@angular/core';

type Scheme = 'light' | 'dark';

const THEME_ATTRIBUTE = 'data-theme';

function forcedScheme(root: HTMLElement): Scheme | null {
  const theme = root.getAttribute(THEME_ATTRIBUTE);
  return theme === 'light' || theme === 'dark' ? theme : null;
}

/** The page colour of a scheme, read from a probe that forces it: the token sheet names no palette per scheme. */
function pageBackground(document: Document, scheme: Scheme): string {
  const probe = document.createElement('span');
  probe.setAttribute(THEME_ATTRIBUTE, scheme);
  probe.hidden = true;
  (document.body ?? document.documentElement).append(probe);
  try {
    return document.defaultView?.getComputedStyle(probe).getPropertyValue('--bg').trim() ?? '';
  } finally {
    probe.remove();
  }
}

/**
 * Points each `<meta name="theme-color" media="(prefers-color-scheme: …)">` at the page colour of its scheme (#1184).
 * A forced `data-theme` wins over the OS, so both tags then carry that scheme. A token that does not resolve (the
 * sheet is not loaded yet) leaves the tag as it is: index.html's colours are the pre-boot fallback.
 */
export function syncThemeColor(document: Document): void {
  const forced = forcedScheme(document.documentElement);
  const colours = new Map<Scheme, string>();
  for (const meta of Array.from(
    document.head.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'),
  )) {
    const scheme = forced ?? ((meta.getAttribute('media') ?? '').includes('dark') ? 'dark' : 'light');
    let colour = colours.get(scheme);
    if (colour === undefined) {
      colour = pageBackground(document, scheme);
      colours.set(scheme, colour);
    }
    if (colour !== '') {
      meta.content = colour;
    }
  }
}

/**
 * Keeps the browser chrome and the iOS status bar (style `default` paints it with theme-color) in the page's colours.
 * It watches `<html>` for a forced theme, so a test or a preview that sets `data-theme` counts too. App-level wiring
 * with one consumer (app.config.ts), hence not a feature library (#1649; it came from `features/skin-setting`).
 */
@Injectable({ providedIn: 'root' })
export class ThemeColorSync {
  constructor() {
    const document = inject(DOCUMENT);
    syncThemeColor(document);
    const observer = new MutationObserver(() => syncThemeColor(document));
    observer.observe(document.documentElement, { attributeFilter: [THEME_ATTRIBUTE] });
    inject(DestroyRef).onDestroy(() => observer.disconnect());
  }
}
