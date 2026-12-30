import { DOCUMENT } from '@angular/common';
import { inject, Injectable } from '@angular/core';
import { EarlierPush, PushHold } from '@console/entities/push';
import {
  deviceStorageOf,
  PERSON_KEY_PREFIX,
  personKeyOf,
  READER_KEY,
  READER_UNCONFIRMED_KEY,
  type ReaderChange,
} from '@console/shared/platform';

/** `sessionStorage`: the changes of person this tab reloaded for lately. */
export const READER_RELOAD_KEY = 'tc.reader-reload.v1';
/** The same change of person reloads a tab at most once in this window, so a reload can never loop. */
export const READER_RELOAD_WINDOW_MS = 30_000;

/**
 * Keys of consoles before state named its person (#1720): state that names nobody cannot be given to anybody, so it
 * goes on every start and whenever a tab on an older console writes it again. The retired look switch's key goes with
 * them (#1649): nothing reads it any more.
 */
export const UNOWNED_KEYS: readonly string[] = [
  'tc.state.v1',
  'tc.answered.v1',
  'tc.analytics.v1',
  'tc.demo-leaf.v1',
  'tc.skin.v1',
];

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
    // Another tab may have done it: then this page only loads again.
    if (change.isAnswered && !this.isPassed(change)) {
      this.hold.hold();
      await this.endPush();
      this.device.write(READER_KEY, change.to);
      this.dropOthersState();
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

  /** Deletes what belongs to anyone but the stored reader; a tab may have written it as the browser was passed on. */
  dropOthersState(): void {
    for (const key of this.device.keys()) {
      const reader = this.device.read(READER_KEY);
      if (reader !== null && key.startsWith(PERSON_KEY_PREFIX) && !key.startsWith(personKeyOf(reader, ''))) {
        this.device.remove(key);
      }
    }
  }

  dropUnownedState(): void {
    for (const key of UNOWNED_KEYS) {
      this.device.remove(key);
    }
  }

  /** Once per change in the window, and only when that could be remembered. */
  private spendReload(change: ReaderChange): boolean {
    const pair = `${change.from}>${change.to}`;
    const recent = (this.tab.read(READER_RELOAD_KEY) ?? '')
      .split(' ')
      .filter((spent) => Date.now() - Number(spent.split('@')[1]) < READER_RELOAD_WINDOW_MS);
    if (recent.some((spent) => spent.startsWith(`${pair}@`))) {
      return false;
    }
    return this.tab.write(READER_RELOAD_KEY, [...recent, `${pair}@${String(Date.now())}`].join(' '));
  }
}
