import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  signal,
} from '@angular/core';
import { HEAT_STEPS, heatStepOf } from './chart-geometry';
import { ChartTip, tipAt, type ChartTipView, type TipRow } from './chart-tip';

/** The steps' look, shared by the strips and their scale, so the legend is the same colours as the cells. */
const HEAT_STYLES = `
    :host {
      position: relative;
      display: block;
      min-inline-size: 0;
    }

    .heat__name {
      margin: 0 0 var(--space-1);
      overflow: hidden;
      color: var(--text-2);
      font-size: var(--fs-xs);
      font-weight: var(--fw-medium);
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .heat {
      display: grid;
      grid-template-columns: auto repeat(24, minmax(0, 1fr));
      align-items: stretch;
      gap: var(--space-px);
      border-radius: var(--r-xs);
      outline: none;
    }

    .heat:focus-visible {
      outline: var(--focus-w) solid var(--focus);
      outline-offset: var(--focus-offset);
    }

    .heat__day {
      grid-column: 1;
      padding-inline-end: var(--space-1);
      color: var(--night-text-2);
      font-size: var(--fs-2xs);
      line-height: 1;
    }

    .heat__cell {
      display: block;
      min-block-size: var(--space-2);
      border-radius: var(--space-px);
      background: var(--night-chart-build);
      opacity: 0.07;
    }

    .heat--1 {
      opacity: 0.24;
    }

    .heat--2 {
      opacity: 0.45;
    }

    .heat--3 {
      opacity: 0.7;
    }

    .heat--4 {
      opacity: 1;
    }

    @media (max-width: 519.98px) {
      .heat__cell {
        min-block-size: var(--space-3);
      }
    }

    .heat-scale {
      display: flex;
      align-items: center;
      gap: var(--space-3);
      margin: 0;
      color: var(--text-3);
      font-size: var(--fs-2xs);
    }

    .heat-scale__ramp {
      display: inline-flex;
      gap: var(--space-px);
    }

    .heat-scale .heat__cell {
      inline-size: var(--space-3);
      block-size: var(--space-3);
    }
`;

export interface HeatCellTip {
  readonly title: string;
  readonly rows: readonly TipRow[];
}

interface HeatCell {
  readonly day: number;
  readonly hour: number;
  readonly minutes: number;
  readonly step: number;
}

/**
 * One runner's week × hour load (#783 Мощности): busy minutes per local hour in one hue, light to dark by quarter of
 * the hour. The strip is one keyboard stop whose name sums it up; the hours are in the card's table twin, and each
 * cell has a hover tooltip.
 */
@Component({
  selector: 'tc-heat-strip',
  imports: [ChartTip],
  template: `
    <p class="heat__name" dir="auto">{{ name() }}</p>
    <div class="heat" tabindex="0" role="img" [attr.aria-label]="aria()">
      @for (day of weekdays(); track $index; let d = $index) {
        <span class="heat__day" [style.grid-row]="d + 1" aria-hidden="true">{{ day }}</span>
      }
      @for (cell of cells(); track $index) {
        <span
          class="heat__cell"
          [class]="'heat--' + cell.step"
          [style.grid-row]="cell.day + 1"
          [style.grid-column]="cell.hour + 2"
          (mousemove)="showTip($event, cell)"
          (mouseleave)="tip.set(null)"
        ></span>
      }
    </div>
    <tc-chart-tip [tip]="tip()" />
  `,
  styles: HEAT_STYLES,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HeatStrip {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** The runner as the reader may see it: its name for the owner, «Раннер N» for a member. */
  readonly name = input.required<string>();
  /** Busy minutes: 7 rows (Monday first) × 24 hours. */
  readonly busyMinutes = input.required<readonly (readonly number[])[]>();
  /** Short weekday names, Monday first. */
  readonly weekdays = input.required<readonly string[]>();
  /** The strip's accessible name: what the week looked like, in one sentence. */
  readonly aria = input.required<string>();
  readonly cellTip = input.required<(day: number, hour: number, minutes: number) => HeatCellTip>();

  protected readonly tip = signal<ChartTipView | null>(null);
  protected readonly cells = computed((): readonly HeatCell[] =>
    this.busyMinutes().flatMap((hours, day) =>
      hours.map((minutes, hour) => ({ day, hour, minutes, step: heatStepOf(minutes) })),
    ),
  );

  protected showTip(event: Event, cell: HeatCell): void {
    const tip = this.cellTip()(cell.day, cell.hour, cell.minutes);
    this.tip.set(tipAt(event, this.host.nativeElement, tip.title, tip.rows));
  }
}

/** The load strips' legend: «0 — 60 мин в час» over the five steps, decorative (each strip names itself). */
@Component({
  selector: 'tc-heat-scale',
  template: `
    <p class="heat-scale" aria-hidden="true">
      <span>{{ label() }}</span>
      <span class="heat-scale__ramp">
        @for (step of steps; track step) {
          <span class="heat__cell" [class]="'heat--' + step"></span>
        }
      </span>
    </p>
  `,
  styles: HEAT_STYLES,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HeatScale {
  readonly label = input.required<string>();
  protected readonly steps = Array.from({ length: HEAT_STEPS + 1 }, (_, step) => step);
}
