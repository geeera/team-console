import { DOCUMENT } from '@angular/common';
import { DestroyRef, type EnvironmentProviders, inject, provideEnvironmentInitializer } from '@angular/core';

/** How the user last acted: a tap, a click or a pen (`pointer`), or a key (`keyboard`). */
export type InputModality = 'pointer' | 'keyboard';

/** The `<html>` attribute `base.css` reads: an arrival heading shows its focus ring only under `keyboard`. */
export const INPUT_MODALITY_ATTRIBUTE = 'data-input';

const MODIFIER_KEYS: ReadonlySet<string> = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'AltGraph',
  'CapsLock',
]);

/**
 * The modality an event says the user is in, or `null` when it says nothing. A modifier pressed alone (Shift before a
 * click, ⌘ to switch apps) is not a keyboard action; a pointer press always is a pointer one.
 */
export function modalityOfEvent(
  event: Pick<Event, 'type'> & { readonly key?: string },
): InputModality | null {
  if (event.type === 'pointerdown' || event.type === 'mousedown' || event.type === 'touchstart') {
    return 'pointer';
  }
  if (event.type === 'keydown') {
    return event.key === undefined || MODIFIER_KEYS.has(event.key) ? null : 'keyboard';
  }
  return null;
}

/**
 * Keeps `data-input` on `<html>` in step with the last input (#1423 S8, UX audit F1, UI audit V9). A route moves
 * focus to its heading for screen readers; browsers decide `:focus-visible` for such a scripted focus by their own
 * heuristics (WebKit shows it after a tap), so the ring on an arrival heading follows this instead: none after a
 * click or a tap, the ring after a key. Starts as `pointer`, so a fresh load or a reload never shows it. Returns the
 * function that stops listening.
 */
export function trackInputModality(document: Document): () => void {
  const root = document.documentElement;
  const update = (event: Event): void => {
    const modality = modalityOfEvent(event as Event & { readonly key?: string });
    if (modality !== null && root.getAttribute(INPUT_MODALITY_ATTRIBUTE) !== modality) {
      root.setAttribute(INPUT_MODALITY_ATTRIBUTE, modality);
    }
  };
  root.setAttribute(INPUT_MODALITY_ATTRIBUTE, 'pointer');
  // Capture, so a handler that stops propagation (a menu's keys, the canvas's pointer) cannot hide the input.
  const options: AddEventListenerOptions = { capture: true, passive: true };
  document.addEventListener('pointerdown', update, options);
  document.addEventListener('keydown', update, options);
  return () => {
    document.removeEventListener('pointerdown', update, options);
    document.removeEventListener('keydown', update, options);
  };
}

/** Starts `trackInputModality` with the app (`app.config.ts`) and stops it with the app's injector. */
export function provideInputModality(): EnvironmentProviders {
  return provideEnvironmentInitializer(() => {
    inject(DestroyRef).onDestroy(trackInputModality(inject(DOCUMENT)));
  });
}
