import { DOCUMENT } from '@angular/common';
import { DestroyRef, effect, inject, Injectable, InjectionToken, Injector, signal } from '@angular/core';
import { DeviceReader } from '@console/shared/platform';
import type { ReaderHandover } from './reader-handover';

/** Behind a token, so specs never reload the test runner and can fail the chunk. */
export interface ReaderChangePlatform {
  reload(): void;
  /** In a chunk of its own: almost no start needs it. */
  loadHandover(): Promise<typeof ReaderHandover>;
}

export const READER_CHANGE_PLATFORM = new InjectionToken<ReaderChangePlatform>('READER_CHANGE_PLATFORM', {
  providedIn: 'root',
  factory: () => {
    const document = inject(DOCUMENT);
    return {
      reload: () => document.location.reload(),
      loadHandover: async () => (await import('./reader-handover')).ReaderHandover,
    };
  },
});

/**
 * Notices that another person signed in and has `ReaderHandover` pass this browser on to them; `App` draws no screen
 * meanwhile.
 */
@Injectable({ providedIn: 'root' })
export class ReaderChanges {
  private readonly reader = inject(DeviceReader);
  private readonly platform = inject(READER_CHANGE_PLATFORM);
  private readonly injector = inject(Injector);

  /** The page could not load again by itself; the person has to. */
  readonly isStopped = signal(false);

  constructor() {
    effect(() => void this.handOver());
    const view = inject(DOCUMENT).defaultView;
    const onShown = (event: PageTransitionEvent): void => {
      // Back or forward to a page from before the change.
      if (event.persisted && this.reader.isOutdated()) {
        this.platform.reload();
      }
    };
    view?.addEventListener('pageshow', onShown);
    inject(DestroyRef).onDestroy(() => view?.removeEventListener('pageshow', onShown));
  }

  private async handOver(): Promise<void> {
    const change = this.reader.change();
    if (change === null) {
      return;
    }
    try {
      const handover = this.injector.get(await this.platform.loadHandover());
      if (await handover.pass(change)) {
        this.platform.reload();
        return;
      }
    } catch (error: unknown) {
      // The stored state still waits for its reader, so the next load starts the change again.
      console.error('[reader] the change failed', error);
    }
    this.isStopped.set(true);
  }
}
