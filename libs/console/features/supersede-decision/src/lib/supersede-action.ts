import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { DecisionLogStore, itemLabelOf } from '@console/entities/decision-log';
import { localDayOf, TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Button, Sheet } from '@console/shared/ui';
import type { DecisionLogEntryDto, DecisionLogRef } from '@shared/contracts';
import {
  SUPERSEDE_CONFIRM_ID,
  SupersedeSheet,
  type SupersedeSheetData,
  type SupersedeSheetResult,
} from './supersede-sheet';

/** The earlier decision's words in the sheet's subtitle, cut to one line. */
const SUBTITLE_WORDS_MAX = 60;

/** A stored «Заменено» mark, for the page to announce and to move focus. */
export interface SupersedeMarked {
  readonly earlier: DecisionLogRef;
  readonly later: DecisionLogRef;
}

function wordsOf(entry: DecisionLogEntryDto): string {
  const words = entry.ownerSaid.trim() === '' ? entry.item.title : entry.ownerSaid.trim();
  const chars = Array.from(words);
  return chars.length > SUBTITLE_WORDS_MAX ? `${chars.slice(0, SUBTITLE_WORDS_MAX).join('')}…` : words;
}

/**
 * «Отметить как заменённое» on one entry of the log (#1327 S5), the owner's only: the caller shows it to the owner of
 * an entry not yet replaced, and the API's 403 is the backstop. Opens `SupersedeSheet`; a stored mark is drawn on
 * both entries at once (`DecisionLogStore.markSuperseded`) and reported through `marked`. There is no undo.
 */
@Component({
  selector: 'tc-supersede-action',
  imports: [Button, TranslocoPipe],
  template: `
    <button
      tc-button
      size="sm"
      variant="quiet"
      type="button"
      class="supersede-action"
      data-testid="supersede-open"
      [attr.aria-disabled]="isOpen() ? 'true' : null"
      (click)="open()"
    >
      {{ 'decisions.supersede.action' | transloco }}
    </button>
  `,
  styles: `
    :host {
      display: contents;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SupersedeAction {
  readonly entry = input.required<DecisionLogEntryDto>();
  readonly marked = output<SupersedeMarked>();

  private readonly sheet = inject(Sheet);
  private readonly store = inject(DecisionLogStore);
  private readonly transloco = inject(TranslocoService);

  protected readonly isOpen = signal(false);

  protected async open(): Promise<void> {
    if (this.isOpen()) {
      return;
    }
    const decision = this.entry();
    const lang = this.transloco.getActiveLang();
    this.isOpen.set(true);
    try {
      const ref = this.sheet.open<SupersedeSheetResult, SupersedeSheetData>(SupersedeSheet, {
        title: this.transloco.translate('decisions.supersede.title'),
        subtitle: this.transloco.translate('decisions.supersede.subtitle', {
          date: localDayOf(decision.decidedAt, lang),
          key: itemLabelOf(decision),
          words: wordsOf(decision),
        }),
        width: 'wide',
        describedBy: SUPERSEDE_CONFIRM_ID,
        data: { decision },
      });
      const result = await firstValueFrom(ref.closed);
      if (result?.kind === 'marked') {
        this.store.markSuperseded(result.earlier, result.later);
        this.marked.emit({ earlier: result.earlier, later: result.later });
      } else if (result?.kind === 'stale') {
        await this.store.refresh();
      }
    } finally {
      this.isOpen.set(false);
    }
  }
}
