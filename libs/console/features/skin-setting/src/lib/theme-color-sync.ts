import { DOCUMENT } from '@angular/common';
import { DestroyRef, inject, Injectable } from '@angular/core';
import { SKIN_ATTRIBUTE } from './skin-applier';

type Scheme = 'light' | 'dark';

const THEME_ATTRIBUTE = 'data-theme';

/** ADR 0012 names «Пульт»'s page colours outright: a scoped `--bg` probe would hit the OS-dark descendant rule. */
const PULT_BACKGROUND: Readonly<Record<Scheme, string>> = { light: '--pult-day-bg', dark: '--night-bg' };

function forcedScheme(root: HTMLElement): Scheme | null {
  const theme = root.getAttribute(THEME_ATTRIBUTE);
  return theme === 'light' || theme === 'dark' ? theme : null;
}

function readToken(element: Element, name: string): string {
  return element.ownerDocument.defaultView?.getComputedStyle(element).getPropertyValue(name).trim() ?? '';
}

/** Paper Desk keeps no named palette, so its `--bg` is read from a probe that forces the scheme. */
function classicBackground(document: Document, scheme: Scheme): string {
  const probe = document.createElement('span');
  probe.setAttribute(THEME_ATTRIBUTE, scheme);
  probe.hidden = true;
  (document.body ?? document.documentElement).append(probe);
  try {
    return readToken(probe, '--bg');
  } finally {
    probe.remove();
  }
}

function pageBackground(document: Document, scheme: Scheme): string {
  const root = document.documentElement;
  return root.hasAttribute(SKIN_ATTRIBUTE)
    ? readToken(root, PULT_BACKGROUND[scheme])
    : classicBackground(document, scheme);
}

/**
 * Points each `<meta name="theme-color" media="(prefers-color-scheme: …)">` at the page colour of the current skin
 * (#1184). A forced `data-theme` wins over the OS, so both tags then carry that scheme. A token that does not resolve
 * (the sheet is not loaded yet) leaves the tag as it is: index.html's Paper Desk colours are the pre-boot fallback.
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
 * Keeps the browser chrome and the iOS status bar (style `default` paints it with theme-color) in the skin's colours.
 * It watches `<html>` rather than the store, so `skin-init.js`, the Settings choice and a forced theme all count.
 */
@Injectable({ providedIn: 'root' })
export class ThemeColorSync {
  constructor() {
    const document = inject(DOCUMENT);
    syncThemeColor(document);
    const observer = new MutationObserver(() => syncThemeColor(document));
    observer.observe(document.documentElement, { attributeFilter: [SKIN_ATTRIBUTE, THEME_ATTRIBUTE] });
    inject(DestroyRef).onDestroy(() => observer.disconnect());
  }
}
