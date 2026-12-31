import { DOCUMENT } from '@angular/common';
import { DestroyRef, inject, Injectable } from '@angular/core';
import { PushHold } from '@console/entities/push';
import { ReaderHandover, UNOWNED_KEYS } from './reader-handover';

/**
 * What a change of person leaves for later: push that could not be ended, state a tab wrote too late, and state of a
 * console that named no person.
 */
@Injectable({ providedIn: 'root' })
export class ReaderUpkeep {
  private readonly hold = inject(PushHold);
  private readonly handover = inject(ReaderHandover);
  private readonly view = inject(DOCUMENT).defaultView;
  private readonly destroyRef = inject(DestroyRef);

  start(): void {
    this.handover.dropOthersState();
    this.handover.dropUnownedState();
    if (this.hold.isHeld()) {
      void this.handover.endPush();
    }
    // A tab still open on an older console writes the old keys again.
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== null && event.newValue !== null && UNOWNED_KEYS.includes(event.key)) {
        this.handover.dropUnownedState();
      }
    };
    this.view?.addEventListener('storage', onStorage);
    this.destroyRef.onDestroy(() => this.view?.removeEventListener('storage', onStorage));
  }
}
