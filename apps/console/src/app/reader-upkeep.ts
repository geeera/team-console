import { DOCUMENT } from '@angular/common';
import { inject, Injectable } from '@angular/core';
import { PushHold } from '@console/entities/push';
import { DeviceReader } from '@console/shared/platform';
import { READER_CHANGE_PLATFORM } from './reader-change';
import { ReaderHandover } from './reader-handover';

/**
 * What a change of person leaves for later: push that could not be ended, state a tab wrote too late, and pages the
 * browser kept in memory.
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
    if (this.hold.isHeld()) {
      void this.handover.endPush();
    }
    const onShown = (event: PageTransitionEvent): void => {
      // Back or forward to a page from before the change.
      if (event.persisted && this.reader.isOutdated()) {
        this.platform.reload();
      }
    };
    this.view?.addEventListener('pageshow', onShown);
    return () => this.view?.removeEventListener('pageshow', onShown);
  }
}
