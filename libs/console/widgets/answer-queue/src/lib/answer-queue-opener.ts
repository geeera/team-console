import { BreakpointObserver } from '@angular/cdk/layout';
import { DOCUMENT } from '@angular/common';
import { inject, Injectable, signal } from '@angular/core';
import type { QuestionItem } from '@console/entities/question';
import { TranslocoService } from '@console/shared/i18n';
import { BREAKPOINTS, Sheet } from '@console/shared/ui';
import { firstValueFrom } from 'rxjs';
import { AnswerQueue, type AnswerQueueData } from './answer-queue';
import { type AnswerQueueSource, itemsAfter, queueKeyOf } from './answer-queue.model';

/**
 * Opens «По очереди» (#1323) over a list: the whole screen on the phone with «Пропустить» in the head, the kit's wide
 * dialog elsewhere. The sheet is one history entry, so Back leaves it in one step (UX spec §4.2) and the list's URL
 * stays the list's. One queue at a time.
 */
@Injectable({ providedIn: 'root' })
export class AnswerQueueOpener {
  private readonly sheet = inject(Sheet);
  private readonly transloco = inject(TranslocoService);
  private readonly breakpoints = inject(BreakpointObserver);
  private readonly document = inject(DOCUMENT);

  private readonly open$ = signal(false);
  readonly isOpen = this.open$.asReadonly();

  /** A receipt's «Ещё ждут: n — ответить по очереди»: the list's rest, starting after the item just answered. */
  async openAfter(source: AnswerQueueSource, answered: QuestionItem): Promise<void> {
    await this.open(source, itemsAfter(source.queueItems(), queueKeyOf(answered)));
  }

  /**
   * Resolves once the queue has closed. Focus then returns to what opened it (the kit restores it); when that is gone
   * from the page — the last answers took the entry button with them — it goes to the list's lead (UX spec §8).
   */
  async open(source: AnswerQueueSource, items: readonly QuestionItem[]): Promise<void> {
    if (this.open$() || items.length === 0) {
      return;
    }
    const opener = this.document.activeElement;
    const position = signal('');
    const isPhone = this.breakpoints.isMatched(BREAKPOINTS.phone);
    this.open$.set(true);
    try {
      const ref = this.sheet.open<void, AnswerQueueData>(AnswerQueue, {
        title: this.transloco.translate('queue.title'),
        subtitle: position,
        data: { source, items, position },
        width: 'wide',
        headAction: true,
        historyEntry: true,
        autoFocus: '[tc-card-title]',
        ...(isPhone ? { size: 'full' as const } : {}),
      });
      await firstValueFrom(ref.closed);
    } finally {
      this.open$.set(false);
    }
    // The kit restores focus as the sheet detaches; check once that has happened.
    setTimeout(() => {
      const active = this.document.activeElement;
      const isLost = active === null || active === this.document.body || !active.isConnected;
      if (isLost || (opener instanceof HTMLElement && !opener.isConnected)) {
        source.focusLead();
      }
    });
  }
}
