import { DOCUMENT } from '@angular/common';
import { DestroyRef, effect, inject, Injectable, InjectionToken, Injector, signal } from '@angular/core';
import { PushHold } from '@console/entities/push';
import { DeviceReader, type ReaderChange } from '@console/shared/platform';

/** Behind a token, so specs never reload the test runner and choose how push ends. */
export interface ReaderChangePlatform {
  reload(): void;
  /** `EarlierPush.end()`, in a chunk of its own: almost no start needs it. */
  endEarlierPush(): Promise<boolean>;
}

export const READER_CHANGE_PLATFORM = new InjectionToken<ReaderChangePlatform>('READER_CHANGE_PLATFORM', {
  providedIn: 'root',
  factory: () => {
    const document = inject(DOCUMENT);
    const injector = inject(Injector);
    return {
      reload: () => document.location.reload(),
      endEarlierPush: async () => {
        const { EarlierPush } = await import('@console/entities/push');
        return injector.get(EarlierPush).end();
      },
    };
  },
});

/**
 * Hands this browser over when another person signs in: the earlier one's push ends, what they stored goes, and the
 * page loads once more as the new person's. `App` draws no screen meanwhile.
 *
 * Push that could not be ended never holds the new person up: it stays off (`PushHold`), and every later start tries
 * once more in the background.
 */
@Injectable({ providedIn: 'root' })
export class ReaderHandover {
  private readonly reader = inject(DeviceReader);
  private readonly hold = inject(PushHold);
  private readonly platform = inject(READER_CHANGE_PLATFORM);

  /** The page could not load again by itself; the person has to. */
  readonly isStopped = signal(false);

  constructor() {
    const view = inject(DOCUMENT).defaultView;
    const onShown = (event: PageTransitionEvent): void => {
      // Back or forward to a page kept in memory from before the change.
      if (event.persisted && this.reader.isOutdated()) {
        this.platform.reload();
      }
    };
    view?.addEventListener('pageshow', onShown);
    inject(DestroyRef).onDestroy(() => view?.removeEventListener('pageshow', onShown));

    if (this.hold.isHeld()) {
      void this.endPush();
    }
    effect(() => {
      const change = this.reader.change();
      if (change !== null) {
        void this.handOver(change);
      }
    });
  }

  private async handOver(change: ReaderChange): Promise<void> {
    if (!this.reader.isHandedOver(change)) {
      this.hold.hold();
      await this.endPush();
      this.reader.handOver(change);
    }
    if (this.reader.spendReload(change)) {
      this.platform.reload();
      return;
    }
    console.error('[reader] the page already reloaded for this change; waiting for the person');
    this.isStopped.set(true);
  }

  private async endPush(): Promise<void> {
    try {
      if (await this.platform.endEarlierPush()) {
        this.hold.release();
      }
    } catch (error: unknown) {
      console.error('[reader] could not end push; it stays off until a later start', error);
    }
  }
}
