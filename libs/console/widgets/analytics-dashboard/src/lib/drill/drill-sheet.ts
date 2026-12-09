import { ChangeDetectionStrategy, Component, inject, type Signal } from '@angular/core';
import type { AnalyticsDrillStatus } from '@console/entities/analytics';
import { DIALOG_DATA } from '@console/shared/ui';
import type { AnalyticsFormat } from '../analytics-format';
import { AnalyticsDrillList } from './drill-list';
import type { DrillRow } from './drill-rows';

/** Everything the drill-down shows, as one value the panel and the sheet both read. */
export interface DrillView {
  readonly title: string;
  readonly sub: string;
  readonly status: AnalyticsDrillStatus;
  readonly rows: readonly DrillRow[];
  readonly hasMore: boolean;
  readonly isLoadingMore: boolean;
  readonly moreFailed: boolean;
  /** A sprint's list cut short by the Worker's cap (#1242); empty otherwise. */
  readonly note: string;
}

export interface AnalyticsDrillSheetData {
  /** Follows the store while the sheet is open: the rows land, «Ещё» appends. */
  readonly view: Signal<DrillView | null>;
  readonly format: Signal<AnalyticsFormat>;
  readonly more: () => void;
  readonly retry: () => void;
}

/**
 * The drill-down as a `Sheet` body on the phone (#783 S4): the sheet draws the title, the count line and Close, focuses
 * Close, closes on Escape and the scrim, and gives focus back to the mark that opened it.
 */
@Component({
  selector: 'tc-analytics-drill-sheet',
  imports: [AnalyticsDrillList],
  template: `
    @if (data.view(); as view) {
      <tc-analytics-drill-list
        [format]="data.format()"
        [status]="view.status"
        [rows]="view.rows"
        [hasMore]="view.hasMore"
        [isLoadingMore]="view.isLoadingMore"
        [moreFailed]="view.moreFailed"
        [note]="view.note"
        (more)="data.more()"
        (retried)="data.retry()"
      />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AnalyticsDrillSheet {
  protected readonly data = inject<AnalyticsDrillSheetData>(DIALOG_DATA);
}
