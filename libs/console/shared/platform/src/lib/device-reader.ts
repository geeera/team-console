import { DOCUMENT } from '@angular/common';
import { DestroyRef, inject, Injectable, signal } from '@angular/core';
import { deviceStorageOf } from './device-storage';

/** The person whose state this browser keeps: the opaque id the api puts on its answers. */
export const READER_KEY = 'tc.reader.v1';
/** Stands while the next person to sign in may be another one: their first answer says who it is. */
export const READER_UNCONFIRMED_KEY = 'tc.reader-unconfirmed.v1';
/** `sessionStorage`: the last change of person this tab reloaded for. */
export const READER_RELOAD_KEY = 'tc.reader-reload.v1';
/** Everything stored under this prefix belongs to one person and goes when another one signs in. */
export const PERSON_KEY_PREFIX = 'tc.person.';

/** The same change of person reloads a tab at most once in this window, so a reload can never loop. */
export const READER_RELOAD_WINDOW_MS = 30_000;

const READER_ID = /^[0-9a-f]{32}$/;

export interface ReaderChange {
  readonly from: string;
  readonly to: string;
}

/** One stored value of the person signed in. */
export interface PersonStorage {
  /** Null while nothing is stored, storage is unavailable, or it is not known yet whose the value is. */
  read(): string | null;
  /** Stores nothing while `isOpen()` is false. May throw (quota, private mode). */
  write(value: string): void;
  /** Whether what is stored is known to be this page's reader's. */
  isOpen(): boolean;
}

/** `known` also covers a page that has seen no reader yet; `changing` lasts until the page reloads. */
type ReaderPhase = 'known' | 'waiting' | 'changing';

/**
 * Whose state this browser keeps. The api names the reader on its answers (`readerInterceptor`), and this keeps the
 * state of the last one only. The id is a storage label: it never grants, skips or implies any access, and it is never
 * logged or sent anywhere.
 *
 * - The same reader keeps everything, also after signing in again.
 * - After an expired session nothing stored is read until an answer names its reader (`waiting`).
 * - Only a different id on an answer is another person; an answer without one says nothing.
 * - A page belongs to one reader. When another tab hands the browser over, this page stops reading and writing at once.
 */
@Injectable({ providedIn: 'root' })
export class DeviceReader {
  private readonly view = inject(DOCUMENT).defaultView;
  private readonly storage = deviceStorageOf(this.view, 'reader');
  private readonly tab = deviceStorageOf(this.view, 'reader', 'session');

  /** Who this page is for; null until an answer names a reader on a new device. */
  private own = this.stored();
  private readonly phase = signal<ReaderPhase>(
    this.own !== null && this.storage.read(READER_UNCONFIRMED_KEY) !== null ? 'waiting' : 'known',
  );
  private asked = 0;
  private readonly openListeners = new Set<() => void>();

  /** Another person signed in; set once, until the page reloads. */
  readonly change = signal<ReaderChange | null>(null);

  constructor() {
    const onStorage = (event: StorageEvent): void => {
      const reader = event.newValue;
      if (event.key === READER_KEY && isReaderId(reader) && this.own !== null && reader !== this.own) {
        this.startChange(this.own, reader);
      }
    };
    this.view?.addEventListener('storage', onStorage);
    inject(DestroyRef).onDestroy(() => this.view?.removeEventListener('storage', onStorage));
  }

  /** Taken when a request leaves and handed back to `seen()`, which ignores answers asked for before the last change. */
  askedAt(): number {
    return this.asked;
  }

  /** An answer named its reader. */
  seen(id: string | null, askedAt: number): void {
    if (!isReaderId(id) || askedAt !== this.asked || this.phase() === 'changing') {
      return;
    }
    const stored = this.stored();
    const other = [this.own, stored].find((reader) => reader !== null && reader !== id) ?? null;
    if (other !== null) {
      this.startChange(other, id);
      return;
    }
    if (this.own !== null && stored !== null && this.phase() === 'known') {
      return;
    }
    if (this.own === null || this.phase() === 'waiting') {
      this.asked += 1;
    }
    this.own = id;
    this.storage.write(READER_KEY, id);
    this.storage.remove(READER_UNCONFIRMED_KEY);
    this.phase.set('known');
    for (const listener of this.openListeners) {
      listener();
    }
  }

  /** The session ended: whoever signs in next may be another person. */
  unconfirm(): void {
    if (this.own === null || this.phase() !== 'known') {
      return;
    }
    this.asked += 1;
    this.storage.write(READER_UNCONFIRMED_KEY, '1');
    this.phase.set('waiting');
  }

  /** The browser belongs to `change.to` from here: what the earlier person stored goes. */
  handOver(change: ReaderChange): void {
    // Another tab may have done it already, and what is stored now is the new person's.
    if (this.stored() !== change.to) {
      for (const key of this.storage.keys()) {
        if (key.startsWith(PERSON_KEY_PREFIX)) {
          this.storage.remove(key);
        }
      }
      this.storage.remove(READER_KEY);
      this.storage.write(READER_KEY, change.to);
    }
    this.storage.remove(READER_UNCONFIRMED_KEY);
  }

  /** Whether another tab already handed the browser over to `change.to`. */
  isHandedOver(change: ReaderChange): boolean {
    return this.stored() === change.to;
  }

  /** True once per change in the window, and only when that could be remembered. */
  spendReload(change: ReaderChange, now = Date.now()): boolean {
    const pair = `${change.from}>${change.to}`;
    const [lastPair, lastAt] = (this.tab.read(READER_RELOAD_KEY) ?? '').split('@');
    if (lastPair === pair && now - Number(lastAt) < READER_RELOAD_WINDOW_MS) {
      return false;
    }
    return this.tab.write(READER_RELOAD_KEY, `${pair}@${String(now)}`);
  }

  /** A page the browser kept in memory was shown again, and the browser has moved on since. */
  isOutdated(): boolean {
    const stored = this.stored();
    return (
      (this.own !== null && stored !== null && stored !== this.own) ||
      (this.phase() === 'known' && this.storage.read(READER_UNCONFIRMED_KEY) !== null)
    );
  }

  /** Calls `listener` once an answer has settled whose the stored state is. */
  onOpen(listener: () => void): void {
    this.openListeners.add(listener);
  }

  storageOf(name: string): PersonStorage {
    const key = PERSON_KEY_PREFIX + name;
    return {
      read: () => (this.isOpen() ? this.storage.read(key) : null),
      write: (value) => {
        if (this.isOpen()) {
          this.view?.localStorage.setItem(key, value);
        }
      },
      isOpen: () => this.isOpen(),
    };
  }

  private isOpen(): boolean {
    if (this.phase() !== 'known' || this.own === null) {
      return false;
    }
    const stored = this.stored();
    // Storage was cleared under an open page: what this page stores next has to name its reader again.
    return stored === null ? this.storage.write(READER_KEY, this.own) : stored === this.own;
  }

  private startChange(from: string, to: string): void {
    if (this.phase() === 'changing') {
      return;
    }
    this.phase.set('changing');
    if (this.stored() !== to) {
      // A page closed half-way must not open on the earlier person's state.
      this.storage.write(READER_UNCONFIRMED_KEY, '1');
    }
    this.change.set({ from, to });
  }

  private stored(): string | null {
    const id = this.storage.read(READER_KEY);
    return isReaderId(id) ? id : null;
  }
}

function isReaderId(value: string | null): value is string {
  return value !== null && READER_ID.test(value);
}
