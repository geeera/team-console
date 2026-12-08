import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, input } from '@angular/core';
import { columnsOf } from './chart-geometry';
import { PickableMarks } from './pickable-marks';
import { ChartTip, tipAt, type ChartTone, type TipRow } from './chart-tip';

export interface ColumnChartColumn {
  readonly label: string;
  readonly value: number;
  /** An outlined segment on top (carried-over items): outlined, not just lighter, so colour is never the only cue. */
  readonly outline: number;
  readonly valueText: string;
  /** The current sprint: its axis label reads stronger. */
  readonly isStrong: boolean;
  readonly aria: string;
  readonly tip: readonly TipRow[];
}

const WIDTH = { mac: 600, phone: 300 } as const;

/** Columns over equal bands with the value on top (merged per sprint, rounds to merge; #783). */
@Component({
  selector: 'tc-column-chart',
  imports: [ChartTip],
  template: `
    <svg
      class="chart-svg"
      [attr.viewBox]="'0 0 ' + widthOf() + ' ' + height()"
      role="group"
      [attr.aria-label]="label()"
    >
      <line
        class="chart-baseline"
        x1="0"
        [attr.x2]="widthOf()"
        [attr.y1]="geometry().base"
        [attr.y2]="geometry().base"
      />
      @for (column of columns(); track $index; let i = $index) {
        @if (geometry().columns[i]; as col) {
          <g [style.--chart-i]="i">
            <path class="chart-m chart-grow-y" [class]="'chart-m--' + tone()" [attr.d]="col.d" />
            @if (col.outline; as outline) {
              <rect
                class="column__outline chart-grow-y"
                [attr.x]="outline.x"
                [attr.y]="outline.y"
                [attr.width]="outline.w"
                [attr.height]="outline.h"
                rx="3"
              />
            }
            <text class="chart-value" [attr.x]="col.cx" [attr.y]="col.capY" text-anchor="middle">
              {{ column.valueText }}
            </text>
            <text
              class="chart-axis"
              [class.chart-axis--strong]="column.isStrong"
              [attr.x]="col.cx"
              [attr.y]="geometry().base + 16"
              text-anchor="middle"
            >
              {{ column.label }}
            </text>
            <rect
              class="chart-hit"
              [attr.x]="col.hitX"
              y="0"
              [attr.width]="col.hitW"
              [attr.height]="geometry().base"
              tabindex="0"
              [attr.role]="isPickable() ? 'button' : 'img'"
              [attr.aria-label]="column.aria"
              (click)="pick(i)"
              (keydown.enter)="pick(i, $event)"
              (keydown.space)="pick(i, $event)"
              (mousemove)="showTip($event, column)"
              (focus)="showTip($event, column)"
              (mouseleave)="tip.set(null)"
              (blur)="tip.set(null)"
            />
          </g>
        }
      }
    </svg>
    <tc-chart-tip [tip]="tip()" />
  `,
  styleUrl: './chart.css',
  styles: `
    .column__outline {
      fill: none;
      stroke: var(--night-chart-other);
      stroke-width: 1.5;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ColumnChart extends PickableMarks {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly label = input.required<string>();
  readonly columns = input.required<readonly ColumnChartColumn[]>();
  readonly tone = input<ChartTone>('other');
  readonly height = input(170);
  readonly isCompact = input(false);
  /** A narrower plot (a third of a card on a Mac). */
  readonly width = input<number | null>(null);

  protected readonly widthOf = computed(() => this.width() ?? (this.isCompact() ? WIDTH.phone : WIDTH.mac));
  protected readonly geometry = computed(() =>
    columnsOf(
      this.columns().map((column) => ({ value: column.value, outline: column.outline })),
      { width: this.widthOf(), height: this.height(), top: 22, bottom: 26, maxColW: 24 },
    ),
  );

  protected showTip(event: Event, column: ColumnChartColumn): void {
    this.tip.set(tipAt(event, this.host.nativeElement, column.label, column.tip));
  }
}
