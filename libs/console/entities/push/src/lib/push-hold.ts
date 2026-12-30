import { DOCUMENT } from '@angular/common';
import { inject, Injectable, signal } from '@angular/core';
import { deviceStorageOf } from '@console/shared/platform';

/** Stands from a change of person until this browser holds no push subscription from before it. */
export const PUSH_HOLD_KEY = 'tc.push-hold.v1';

/** Whether push stays off on this device until the subscription from before a change of person has ended. */
@Injectable({ providedIn: 'root' })
export class PushHold {
  private readonly storage = deviceStorageOf(inject(DOCUMENT).defaultView, 'push hold');
  private readonly held = signal(this.storage.read(PUSH_HOLD_KEY) !== null);

  readonly isHeld = this.held.asReadonly();

  hold(): void {
    this.storage.write(PUSH_HOLD_KEY, '1');
    this.held.set(true);
  }

  release(): void {
    this.storage.remove(PUSH_HOLD_KEY);
    this.held.set(false);
  }
}
