import { inject, Injectable } from '@angular/core';
import { PushHold } from '@console/entities/push';
import { ReaderHandover } from './reader-handover';

/** What a change of person leaves for later: push that could not be ended, and state a tab wrote too late. */
@Injectable({ providedIn: 'root' })
export class ReaderUpkeep {
  private readonly hold = inject(PushHold);
  private readonly handover = inject(ReaderHandover);

  start(): void {
    this.handover.dropOthersState();
    if (this.hold.isHeld()) {
      void this.handover.endPush();
    }
  }
}
