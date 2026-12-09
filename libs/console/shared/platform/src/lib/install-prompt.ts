import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { INSTALL_PROMPT_CAPTURE } from './install-prompt-capture';
import { installPathOf } from './install-path';
import { Platform } from './platform';

/** `failed`: no kept event, or `prompt()` threw; the browser menu is the way left. */
export type InstallOutcome = 'accepted' | 'dismissed' | 'failed';

/** This launch's way to install, and the one-tap prompt where Chromium offers it. */
@Injectable({ providedIn: 'root' })
export class InstallPrompt {
  private readonly capture = inject(INSTALL_PROMPT_CAPTURE);
  private readonly platformSignals = inject(Platform).signals;

  private readonly event = signal(this.capture.event);
  readonly installedNow = signal(this.capture.isInstalled);
  /** The native dialog is open. */
  readonly isPrompting = signal(false);
  readonly hasEvent = computed(() => this.event() !== null);
  readonly path = computed(() =>
    installPathOf(this.platformSignals, { hasEvent: this.hasEvent(), installedNow: this.installedNow() }),
  );

  constructor() {
    const unsubscribe = this.capture.subscribe(() => {
      this.event.set(this.capture.event);
      this.installedNow.set(this.capture.isInstalled);
    });
    inject(DestroyRef).onDestroy(unsubscribe);
  }

  async prompt(): Promise<InstallOutcome> {
    const event = this.capture.event;
    if (event === null || this.isPrompting()) {
      return 'failed';
    }
    this.isPrompting.set(true);
    try {
      await event.prompt();
    } catch (error: unknown) {
      // Not spent: the event stays kept, so a second tap may still open the dialog.
      console.warn('install: the install dialog did not open', error);
      this.isPrompting.set(false);
      return 'failed';
    }
    try {
      const { outcome } = await event.userChoice;
      if (outcome === 'accepted') {
        this.capture.markInstalled();
      } else {
        this.capture.spend();
      }
      return outcome;
    } catch (error: unknown) {
      console.warn('install: no answer from the install dialog', error);
      this.capture.spend();
      return 'failed';
    } finally {
      this.isPrompting.set(false);
    }
  }
}
