import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** The chart series of #783 (`--night-chart-*`): building, checks, planning and the queue, everything else. */
export type ChartTone = 'build' | 'check' | 'plan' | 'other';

export interface TipRow {
  /** The swatch: a series, the outlined «carried» mark, or none for a total. */
  readonly tone: ChartTone | 'carry' | null;
  readonly label: string;
  readonly value: string;
}

export interface ChartTipView {
  readonly x: number;
  readonly y: number;
  readonly title: string;
  readonly rows: readonly TipRow[];
  /** Opens to the left of the mark near the right edge, so it never leaves the card. */
  readonly isFlipped: boolean;
}

const FLIP_AT = 0.6;

/**
 * Where the tooltip of a mark goes inside `host`: at the pointer while it moves, above the mark's centre on focus.
 * `null` when the event has no element to measure.
 */
export function tipAt(
  event: Event,
  host: HTMLElement,
  title: string,
  rows: readonly TipRow[],
): ChartTipView | null {
  const target = event.currentTarget;
  if (!(target instanceof Element)) {
    return null;
  }
  const box = host.getBoundingClientRect();
  let x: number;
  let y: number;
  if (event instanceof MouseEvent && event.type === 'mousemove') {
    x = event.clientX - box.left;
    y = event.clientY - box.top;
  } else {
    const mark = target.getBoundingClientRect();
    x = mark.left + mark.width / 2 - box.left;
    y = mark.top - box.top;
  }
  return { x, y, title, rows, isFlipped: x > box.width * FLIP_AT };
}

/**
 * A chart's hover and focus tooltip. Decorative for assistive tech: every mark already carries the same words in its
 * accessible name, and the «Таблицей» twin has them all.
 */
@Component({
  selector: 'tc-chart-tip',
  template: `
    @if (tip(); as tip) {
      <div
        class="tip"
        [class.tip--flip]="tip.isFlipped"
        [style.inset-inline-start.px]="tip.x"
        [style.inset-block-start.px]="tip.y"
        aria-hidden="true"
      >
        <p class="tip__title">{{ tip.title }}</p>
        @for (row of tip.rows; track $index) {
          <p class="tip__row">
            @if (row.tone; as tone) {
              <span class="tip__swatch" [class]="'tip__swatch--' + tone"></span>
            }
            <span class="tip__label">{{ row.label }}</span>
            <span class="tip__value">{{ row.value }}</span>
          </p>
        }
      </div>
    }
  `,
  styleUrl: './chart-tip.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChartTip {
  readonly tip = input<ChartTipView | null>(null);
}
