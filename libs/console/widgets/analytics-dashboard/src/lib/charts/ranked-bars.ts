import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, inject, input } from '@angular/core';
import { PickableMarks } from './pickable-marks';
import { ChartTip, tipAt, type ChartTone, type TipRow } from './chart-tip';

export interface RankedBarRow {
  readonly name: string;
  /** The bar's length, 0–1 of the track. */
  readonly share: number;
  readonly valueText: string;
  /** The words for a value that is only a sign («—»); by default the value is read as written. */
  readonly valueSpoken?: string;
  /** What the hover and focus tooltip adds to the row (jobs behind it, its share); none for a bare row. */
  readonly tip?: readonly TipRow[];
}

/** The row with the longest bar, the first of a tie; `null` when no row has one (#1221). */
export function rankedLeaderOf(rows: readonly RankedBarRow[]): RankedBarRow | null {
  return rows.reduce<RankedBarRow | null>(
    (leader, row) => (row.share > 0 && row.share > (leader?.share ?? 0) ? row : leader),
    null,
  );
}

/** What the tooltip adds to a row for a screen reader: its facts other than the value already read (#1221). */
export function rankedTipTextOf(row: RankedBarRow): string {
  return (row.tip ?? [])
    .filter((tip) => tip.value !== row.valueText)
    .map((tip) => `${tip.label}: ${tip.value}`)
    .join(', ');
}

/**
 * A ranked list with a bar per row (who sent work back, QA first time by model, spend by model; #783). The name and
 * the value are read as written and the bar only repeats the value. Every row is a keyboard stop with its tooltip,
 * and a screen reader hears the tooltip's other facts after the value (#1221); the list's summary is the card's
 * (`AnalyticsFormat.rankedSummary`). `isPickable` makes the rows buttons that emit `picked` with their index (a project
 * of «По проектам»).
 */
@Component({
  selector: 'tc-ranked-bars',
  imports: [ChartTip, NgTemplateOutlet],
  template: `
    <ul class="rank" [attr.aria-label]="label()">
      @for (row of rows(); track row.name; let i = $index) {
        <li class="rank__item">
          @if (isPickable()) {
            <button
              type="button"
              class="rank__row rank__row--pick"
              (click)="pick(i)"
              (mousemove)="showTip($event, row)"
              (focus)="showTip($event, row)"
              (mouseleave)="tip.set(null)"
              (blur)="tip.set(null)"
            >
              <ng-container *ngTemplateOutlet="cells; context: { $implicit: row, i }" />
            </button>
          } @else {
            <span
              class="rank__row"
              tabindex="0"
              (mousemove)="showTip($event, row)"
              (focus)="showTip($event, row)"
              (mouseleave)="tip.set(null)"
              (blur)="tip.set(null)"
            >
              <ng-container *ngTemplateOutlet="cells; context: { $implicit: row, i }" />
            </span>
          }
        </li>
      }
    </ul>
    <ng-template #cells let-row let-i="i">
      <span class="rank__name" dir="auto">{{ row.name }}</span>
      <span class="rank__track" aria-hidden="true">
        <span
          class="rank__bar"
          [class]="'rank__bar--' + tone()"
          [style.inline-size.%]="row.share * 100"
          [style.--chart-i]="i"
        ></span>
      </span>
      <span class="rank__value">
        @if (row.valueSpoken; as spoken) {
          <span aria-hidden="true">{{ row.valueText }}</span
          ><span class="tc-sr-only">{{ spoken }}</span>
        } @else {
          {{ row.valueText }}
        }
      </span>
      @if (tipTextOf(row); as more) {
        <span class="tc-sr-only">, {{ more }}</span>
      }
    </ng-template>
    <tc-chart-tip [tip]="tip()" />
  `,
  styles: `
    :host {
      position: relative;
      display: block;
      container-type: inline-size;
      min-inline-size: 0;
    }

    .rank {
      display: flex;
      flex-direction: column;
      gap: var(--space-1);
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .rank__row {
      display: grid;
      /* #1649: the name gets the larger share and two lines, so a runner's name reads whole. */
      grid-template-columns: minmax(0, 7fr) minmax(0, 3fr) minmax(var(--space-10), auto);
      align-items: center;
      gap: var(--space-3);
      inline-size: 100%;
      padding: var(--space-1) var(--space-1);
      border: 0;
      border-radius: var(--r-xs);
      background: none;
      color: inherit;
      font: inherit;
      font-size: var(--fs-xs);
      text-align: start;
      outline: none;
    }

    .rank__row:hover,
    .rank__row:focus-visible {
      background: var(--night-bg);
    }

    .rank__row:focus-visible {
      box-shadow: 0 0 0 var(--focus-w) var(--focus);
    }

    .rank__row--pick {
      cursor: pointer;
    }

    .rank__row--pick:hover .rank__name {
      text-decoration: underline;
    }

    /* A word breaks only if it is wider than the whole row; short of room the name goes above its bar (below). */
    .rank__name {
      display: -webkit-box;
      overflow: hidden;
      overflow-wrap: break-word;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      line-clamp: 2;
    }

    .rank__track {
      display: block;
      block-size: var(--space-2);
      border-radius: var(--r-pill);
      background: var(--night-bg);
    }

    .rank__bar {
      display: block;
      block-size: 100%;
      border-radius: var(--r-pill);
      transform-origin: left;
      animation: rank-grow var(--dur-sig) var(--ease-emph) both;
      animation-delay: calc(var(--chart-i, 0) * var(--dur-fast) / 3 + var(--dur-slow));
    }

    .rank__bar--build {
      background: var(--night-chart-build);
    }

    .rank__bar--check {
      background: var(--night-chart-check);
    }

    .rank__bar--plan {
      background: var(--night-chart-plan);
    }

    .rank__bar--other {
      background: var(--night-chart-other);
    }

    .rank__value {
      font-variant-numeric: tabular-nums;
      font-weight: var(--fw-medium);
      text-align: end;
      white-space: nowrap;
    }

    /* #1649: in a third of a card the name's share was narrower than «Безопасность»; it takes the row instead. */
    @container (max-width: 20rem) {
      .rank__row {
        grid-template-columns: minmax(0, 1fr) minmax(var(--space-10), auto);
        row-gap: var(--space-1);
      }

      .rank__name {
        grid-column: 1 / -1;
      }
    }

    @keyframes rank-grow {
      from {
        transform: scaleX(0);
      }
    }

    /* The duration tokens already collapse under reduced motion; the bars also stand still from the first frame. */
    @media (prefers-reduced-motion: reduce) {
      :host-context(:root:not([data-motion='full'])) .rank__bar {
        animation: none;
      }
    }

    :host-context(:root[data-motion='reduce']) .rank__bar {
      animation: none;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RankedBars extends PickableMarks {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly label = input.required<string>();
  readonly rows = input.required<readonly RankedBarRow[]>();
  readonly tone = input<ChartTone>('check');

  protected readonly tipTextOf = rankedTipTextOf;

  protected showTip(event: Event, row: RankedBarRow): void {
    this.tip.set(
      row.tip === undefined || row.tip.length === 0
        ? null
        : tipAt(event, this.host.nativeElement, row.name, row.tip),
    );
  }
}
