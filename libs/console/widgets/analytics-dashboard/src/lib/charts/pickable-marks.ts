import { Directive, input, output, signal } from '@angular/core';
import type { ChartTipView } from './chart-tip';

/**
 * What the charts' marks share (#1221): the hover and focus tooltip, and with `isPickable` marks that are buttons
 * emitting `picked` with their index, on click, Enter or Space, closing the tooltip they opened.
 */
@Directive()
export abstract class PickableMarks {
  /** Pick a mark to see what is behind it: the marks become buttons that emit their index. */
  readonly isPickable = input(false);
  readonly picked = output<number>();

  protected readonly tip = signal<ChartTipView | null>(null);

  protected pick(index: number, event?: Event): void {
    if (!this.isPickable()) {
      return;
    }
    // Space would scroll the page; Enter on an SVG mark would do nothing else either.
    event?.preventDefault();
    this.tip.set(null);
    this.picked.emit(index);
  }
}
