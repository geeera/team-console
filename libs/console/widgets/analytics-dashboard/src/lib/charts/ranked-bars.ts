import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type { ChartTone } from './chart-tip';

export interface RankedBarRow {
  readonly name: string;
  /** The bar's length, 0–1 of the track. */
  readonly share: number;
  readonly valueText: string;
}

/**
 * A ranked list with a bar per row (who sent work back, QA first time by model; #783). Plain text rows: the name and
 * the value are read as written, the bar only repeats the value.
 */
@Component({
  selector: 'tc-ranked-bars',
  template: `
    <ul class="rank" [attr.aria-label]="label()">
      @for (row of rows(); track row.name; let i = $index) {
        <li class="rank__row">
          <span class="rank__name">{{ row.name }}</span>
          <span class="rank__track" aria-hidden="true">
            <span
              class="rank__bar"
              [class]="'rank__bar--' + tone()"
              [style.inline-size.%]="row.share * 100"
              [style.--chart-i]="i"
            ></span>
          </span>
          <span class="rank__value">{{ row.valueText }}</span>
        </li>
      }
    </ul>
  `,
  styles: `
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
      grid-template-columns: minmax(0, 6fr) minmax(0, 4fr) var(--space-10);
      align-items: center;
      gap: var(--space-3);
      font-size: var(--fs-xs);
    }

    .rank__name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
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

    @keyframes rank-grow {
      from {
        transform: scaleX(0);
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RankedBars {
  readonly label = input.required<string>();
  readonly rows = input.required<readonly RankedBarRow[]>();
  readonly tone = input<ChartTone>('check');
}
