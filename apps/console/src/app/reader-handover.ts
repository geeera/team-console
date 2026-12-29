import { DOCUMENT } from '@angular/common';
import { inject, Injectable } from '@angular/core';
import { EarlierPush, PushHold } from '@console/entities/push';
import {
  deviceStorageOf,
  PERSON_KEY_PREFIX,
  READER_KEY,
  READER_UNCONFIRMED_KEY,
  type ReaderChange,
} from '@console/shared/platform';

/** `sessionStorage`: the last change of person this tab reloaded for. */
export const READER_RELOAD_KEY = 'tc.reader-reload.v1';
/** The same change of person reloads a tab at most once in this window, so a reload can never loop. */
export const READER_RELOAD_WINDOW_MS = 30_000;

/**
 * Passes this browser on to another person: the earlier one's push ends, what they stored goes, and the page may load
 * once more as the new person's. Push that could not be ended never holds the new person up: it stays off
 * (`PushHold`), and later starts try again.
 */
@Injectable({ providedIn: 'root' })
export class ReaderHandover {
  private readonly view = inject(DOCUMENT).defaultView;
  private readonly device = deviceStorageOf(this.view, 'reader');
  private readonly tab = deviceStorageOf(this.view, 'reader', 'session');
  private readonly hold = inject(PushHold);
  private readonly push = inject(EarlierPush);

  /** True when the page may load again now. */
  async pass(change: ReaderChange): Promise<boolean> {
    // Another tab may have done it, and what is stored now is the new person's.
    if (!this.isPassed(change)) {
      this.hold.hold();
      await this.endPush();
      if (!this.isPassed(change)) {
        this.dropState();
        this.device.write(READER_KEY, change.to);
      }
      this.device.remove(READER_UNCONFIRMED_KEY);
    }
    return this.spendReload(change);
  }

  /** Never fails: push that may remain only stays held. */
  async endPush(): Promise<void> {
    try {
      if (await this.push.end()) {
        this.hold.release();
      }
    } catch (error: unknown) {
      console.error('[reader] could not end push; it stays off until a later start', error);
    }
  }

  private isPassed(change: ReaderChange): boolean {
    return this.device.read(READER_KEY) === change.to;
  }

  private dropState(): void {
    for (const key of this.device.keys()) {
      if (key.startsWith(PERSON_KEY_PREFIX)) {
        this.device.remove(key);
      }
    }
    this.device.remove(READER_KEY);
  }

  /** Once per change in the window, and only when that could be remembered. */
  private spendReload(change: ReaderChange): boolean {
    const pair = `${change.from}>${change.to}`;
    const [lastPair, lastAt] = (this.tab.read(READER_RELOAD_KEY) ?? '').split('@');
    if (lastPair === pair && Date.now() - Number(lastAt) < READER_RELOAD_WINDOW_MS) {
      return false;
    }
    return this.tab.write(READER_RELOAD_KEY, `${pair}@${String(Date.now())}`);
  }
}
