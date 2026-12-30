import { DOCUMENT } from '@angular/common';
import { DestroyRef, inject, Injectable, signal } from '@angular/core';
import { deviceStorageOf } from './device-storage';

/** The person whose state this browser keeps: the opaque id the api puts on its answers. */
export const READER_KEY = 'tc.reader.v1';
/** Stands while the next person to sign in may be another one: their first answer says who it is. */
export const READER_UNCONFIRMED_KEY = 'tc.reader-unconfirmed.v1';
/** Everything stored under this prefix belongs to one person and goes when another one signs in. */
export const PERSON_KEY_PREFIX = 'tc.person.';

/** The reader is part of the key, so no timing between tabs can show one person's state to another. */
export function personKeyOf(reader: string, name: string): string {
  return `${PERSON_KEY_PREFIX}${reader}.${name}`;
}

const READER_ID = /^[0-9a-f]{32}$/;

export interface ReaderChange {
  readonly from: string;
  readonly to: string;
  /** A fresh answer named `to`; without it another tab passed the browser on, and this page only has to load again. */
  readonly isAnswered: boolean;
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
        this.startChange({ from: this.own, to: reader, isAnswered: false });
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
    if (this.own !== null && this.own !== id) {
      this.startChange({ from: this.own, to: id, isAnswered: true });
      return;
    }
    const stored = this.stored();
    if (stored !== null && stored !== id) {
      // Another tab stored somebody else meanwhile: who is signed in now is for the next load to find out.
      this.startChange({ from: id, to: stored, isAnswered: false });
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
    return {
      read: () =>
        this.own !== null && this.isOpen() ? this.storage.read(personKeyOf(this.own, name)) : null,
      write: (value) => {
        if (this.own !== null && this.isOpen()) {
          this.view?.localStorage.setItem(personKeyOf(this.own, name), value);
        }
      },
      isOpen: () => this.isOpen(),
    };
  }

  private isOpen(): boolean {
    // Storage cleared under an open page stays closed until the next answer names the reader again (`seen`).
    return this.phase() === 'known' && this.own !== null && this.stored() === this.own;
  }

  private startChange(change: ReaderChange): void {
    if (this.phase() === 'changing') {
      return;
    }
    this.phase.set('changing');
    if (change.isAnswered && this.stored() !== change.to) {
      // A page closed half-way must not open on the earlier person's state.
      this.storage.write(READER_UNCONFIRMED_KEY, '1');
    }
    this.change.set(change);
  }

  private stored(): string | null {
    const id = this.storage.read(READER_KEY);
    return isReaderId(id) ? id : null;
  }
}

function isReaderId(value: string | null): value is string {
  return value !== null && READER_ID.test(value);
}
