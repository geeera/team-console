import { InjectionToken } from '@angular/core';

// Apart from `InstallPrompt` (#1213): `main.ts` needs only this, and that service with its platform reading is lazy.

/** Chromium's install event (not in lib.dom): `prompt()` opens the native dialog once per event. */
export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
  readonly userChoice: Promise<{ readonly outcome: 'accepted' | 'dismissed' }>;
}

export function isBeforeInstallPromptEvent(event: Event): event is BeforeInstallPromptEvent {
  const candidate = event as Partial<BeforeInstallPromptEvent>;
  return typeof candidate.prompt === 'function' && candidate.userChoice instanceof Promise;
}

/**
 * The install event and `appinstalled` as the page saw them, from before Angular started: Chromium can fire
 * `beforeinstallprompt` early, and an event nobody `preventDefault()`s becomes Chrome's own mini-infobar.
 */
export class InstallPromptCapture {
  private kept: BeforeInstallPromptEvent | null = null;
  private installed = false;
  private readonly listeners = new Set<() => void>();

  constructor(view: Pick<Window, 'addEventListener'> | null) {
    view?.addEventListener('beforeinstallprompt', (event: Event) => {
      if (!isBeforeInstallPromptEvent(event)) {
        return;
      }
      event.preventDefault();
      this.kept = event;
      this.notify();
    });
    view?.addEventListener('appinstalled', () => this.markInstalled());
  }

  get event(): BeforeInstallPromptEvent | null {
    return this.kept;
  }

  get isInstalled(): boolean {
    return this.installed;
  }

  /** `prompt()` works once per event; Chrome fires a new one when installing is possible again. */
  spend(): void {
    this.kept = null;
    this.notify();
  }

  markInstalled(): void {
    this.installed = true;
    this.kept = null;
    this.notify();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

let captured: InstallPromptCapture | null = null;

/** Called from `main.ts` before bootstrap; a second call keeps the first capture. */
export function captureInstallPrompt(view: Pick<Window, 'addEventListener'>): InstallPromptCapture {
  captured ??= new InstallPromptCapture(view);
  return captured;
}

/** The capture `main.ts` made; specs provide their own. */
export const INSTALL_PROMPT_CAPTURE = new InjectionToken<InstallPromptCapture>('INSTALL_PROMPT_CAPTURE', {
  providedIn: 'root',
  factory: () => captured ?? new InstallPromptCapture(null),
});
