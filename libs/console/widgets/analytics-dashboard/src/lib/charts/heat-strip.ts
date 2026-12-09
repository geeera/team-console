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
import { ChartTip, tipAt, type TipRow } from './chart-tip';
import { PickableMarks } from './pickable-marks';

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

    .heat--pickable .heat__cell {
      cursor: pointer;
    }

    .heat__cell:focus-visible {
      outline: var(--focus-w) solid var(--focus);
      outline-offset: var(--border-w);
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

const HOURS = 24;
const DAYS = 7;

/** Where an arrow key moves within the week: a day up or down, an hour left or right, never off the strip. */
const MOVES: Readonly<Record<string, readonly [number, number]>> = {
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
};

/**
 * One runner's week × hour load (#783 Мощности): busy minutes per local hour in one hue, light to dark by quarter of
 * the hour. The strip is one keyboard stop whose name sums it up; the hours are in the card's table twin, and each
 * cell has a hover tooltip. With `isPickable` (#1242) each cell is a button that emits `day * 24 + hour`: the strip is
 * still one stop, the arrows move between the cells (roving focus), Enter or Space opens one.
 */
@Component({
  selector: 'tc-heat-strip',
  imports: [ChartTip],
  template: `
    <p class="heat__name" dir="auto">{{ name() }}</p>
    <div
      class="heat"
      [class.heat--pickable]="isPickable()"
      [attr.tabindex]="isPickable() ? null : 0"
      [attr.role]="isPickable() ? 'group' : 'img'"
      [attr.aria-label]="isPickable() ? aria() + ' ' + hint() : aria()"
      (keydown)="move($event)"
    >
      @for (day of weekdays(); track $index; let d = $index) {
        <span class="heat__day" [style.grid-row]="d + 1" aria-hidden="true">{{ day }}</span>
      }
      @for (cell of cells(); track $index; let i = $index) {
        <span
          class="heat__cell"
          [class]="'heat--' + cell.step"
          [style.grid-row]="cell.day + 1"
          [style.grid-column]="cell.hour + 2"
          [attr.role]="isPickable() ? 'button' : null"
          [attr.tabindex]="isPickable() ? (i === active() ? 0 : -1) : null"
          [attr.aria-label]="isPickable() ? cellLabel(cell) : null"
          [attr.data-cell]="cell.day + '-' + cell.hour"
          (click)="pickCell(i)"
          (keydown.enter)="pickCell(i, $event)"
          (keydown.space)="pickCell(i, $event)"
          (focus)="showTip($event, cell)"
          (blur)="tip.set(null)"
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
export class HeatStrip extends PickableMarks {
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
  /** How to move and open a cell, said after the strip's name when its cells are buttons. */
  readonly hint = input('');

  protected readonly cells = computed((): readonly HeatCell[] =>
    this.busyMinutes().flatMap((hours, day) =>
      hours.map((minutes, hour) => ({ day, hour, minutes, step: heatStepOf(minutes) })),
    ),
  );

  /** The cell the strip's one keyboard stop is on; until the reader moves, its busiest. */
  private readonly moved = signal<number | null>(null);
  protected readonly active = computed(() => {
    const moved = this.moved();
    if (moved !== null) {
      return moved;
    }
    const cells = this.cells();
    return cells.reduce((best, cell, i) => (cell.minutes > (cells[best]?.minutes ?? 0) ? i : best), 0);
  });

  protected cellLabel(cell: HeatCell): string {
    const tip = this.cellTip()(cell.day, cell.hour, cell.minutes);
    return `${tip.title}: ${tip.rows.map((row) => `${row.label} ${row.value}`).join(', ')}`;
  }

  protected pickCell(index: number, event?: Event): void {
    this.moved.set(index);
    this.pick(index, event);
  }

  protected move(event: KeyboardEvent): void {
    const step = MOVES[event.key];
    if (!this.isPickable() || step === undefined) {
      return;
    }
    event.preventDefault();
    const current = this.active();
    const day = Math.min(DAYS - 1, Math.max(0, Math.floor(current / HOURS) + step[0]));
    const hour = Math.min(HOURS - 1, Math.max(0, (current % HOURS) + step[1]));
    const next = day * HOURS + hour;
    this.moved.set(next);
    this.host.nativeElement.querySelectorAll<HTMLElement>('.heat__cell')[next]?.focus();
  }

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
