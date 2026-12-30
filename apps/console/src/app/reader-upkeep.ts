import { DOCUMENT } from '@angular/common';
import { inject, Injectable } from '@angular/core';
import { PushHold } from '@console/entities/push';
import { DeviceReader } from '@console/shared/platform';
import { READER_CHANGE_PLATFORM } from './reader-change';
import { ReaderHandover, UNOWNED_KEYS } from './reader-handover';

/**
 * What a change of person leaves for later: push that could not be ended, state a tab wrote too late, state of a
 * console that named no person, and pages the browser kept in memory.
 */
@Injectable({ providedIn: 'root' })
export class ReaderUpkeep {
  private readonly reader = inject(DeviceReader);
  private readonly platform = inject(READER_CHANGE_PLATFORM);
  private readonly hold = inject(PushHold);
  private readonly handover = inject(ReaderHandover);
  private readonly view = inject(DOCUMENT).defaultView;

  /** Returns how to stop. */
  start(): () => void {
    this.handover.dropOthersState();
    this.handover.dropUnownedState();
    if (this.hold.isHeld()) {
      void this.handover.endPush();
    }
    const onShown = (event: PageTransitionEvent): void => {
      // Back or forward to a page from before the change.
      if (event.persisted && this.reader.isOutdated()) {
        this.platform.reload();
      }
    };
    // A tab still open on an older console writes the old keys again.
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== null && event.newValue !== null && UNOWNED_KEYS.includes(event.key)) {
        this.handover.dropUnownedState();
      }
    };
    this.view?.addEventListener('pageshow', onShown);
    this.view?.addEventListener('storage', onStorage);
    return () => {
      this.view?.removeEventListener('pageshow', onShown);
      this.view?.removeEventListener('storage', onStorage);
    };
  }
}
