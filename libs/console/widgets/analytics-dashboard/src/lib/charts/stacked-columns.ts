import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { isAxisLabelShown, stackedColumnsOf, tickDigitsOf } from './chart-geometry';
import { ChartTip, tipAt, type ChartTipView, type ChartTone, type TipRow } from './chart-tip';

export interface StackedColumn {
  /** The bucket on the axis. */
  readonly label: string;
  /** One value per series, in the order of `tones`, from the baseline up. */
  readonly values: readonly number[];
  /** The total above the column, where it is shown. */
  readonly valueText: string;
  /** The mark's accessible name: every number the tooltip shows. */
  readonly aria: string;
  readonly tip: readonly TipRow[];
}

const BOX = {
  mac: { width: 600, labels: 8 },
  phone: { width: 300, labels: 4 },
} as const;
const HEIGHT = 170;
const PAD = { top: 22, bottom: 26, left: 44 } as const;

/**
 * Columns stacked by series per bucket with a value axis (spend by family, #783 Расходы). The total is written on the
 * tallest and the latest column; every column is a keyboard stop with the full split in its tooltip and name.
 */
@Component({
  selector: 'tc-stacked-columns',
  imports: [ChartTip],
  template: `
    <svg
      class="chart-svg"
      [attr.viewBox]="'0 0 ' + box().width + ' ' + height"
      role="group"
      [attr.aria-label]="label()"
    >
      @for (tick of geometry().ticks; track $index) {
        <line
          class="chart-grid"
          [attr.x1]="pad.left"
          [attr.x2]="box().width"
          [attr.y1]="tick.y"
          [attr.y2]="tick.y"
        />
        <text class="chart-axis" [attr.x]="pad.left - 6" [attr.y]="tick.y + 4" text-anchor="end">
          {{ formatTick()(tick.value, tickDigits()) }}
        </text>
      }
      @for (column of columns(); track $index; let i = $index) {
        @if (geometry().columns[i]; as col) {
          <g [style.--chart-i]="i">
            @for (segment of col.segments; track segment.series) {
              <path class="chart-m chart-grow-y" [class]="toneClassOf(segment.series)" [attr.d]="segment.d" />
            }
            @if (col.total > 0 && isValueShown(i)) {
              <text class="chart-value" [attr.x]="col.cx" [attr.y]="col.capY" text-anchor="middle">
                {{ column.valueText }}
              </text>
            }
            @if (isAxisLabelShown(i, columns().length, box().labels)) {
              <text class="chart-axis" [attr.x]="col.cx" [attr.y]="geometry().base + 16" text-anchor="middle">
                {{ column.label }}
              </text>
            }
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
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StackedColumns {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly label = input.required<string>();
  readonly columns = input.required<readonly StackedColumn[]>();
  readonly tones = input.required<readonly ChartTone[]>();
  /** A tick's label, given the digits every tick needs to stay distinct. */
  readonly formatTick = input<(value: number, digits: number) => string>((value) => String(value));
  readonly isCompact = input(false);

  protected readonly height = HEIGHT;
  protected readonly pad = PAD;
  protected readonly isAxisLabelShown = isAxisLabelShown;
  protected readonly tip = signal<ChartTipView | null>(null);
  protected readonly box = computed(() => (this.isCompact() ? BOX.phone : BOX.mac));
  protected readonly geometry = computed(() =>
    stackedColumnsOf(
      this.columns().map((column) => column.values),
      { width: this.box().width, height: HEIGHT, ...PAD, maxColW: 28 },
    ),
  );
  protected readonly tickDigits = computed(() =>
    tickDigitsOf(this.geometry().ticks.map((tick) => tick.value)),
  );
  private readonly tallest = computed(() => {
    const totals = this.geometry().columns.map((column) => column.total);
    return totals.indexOf(Math.max(...totals));
  });

  protected isValueShown(index: number): boolean {
    return index === this.tallest() || index === this.columns().length - 1;
  }

  protected toneClassOf(series: number): string {
    return `chart-m--${this.tones()[series] ?? 'other'}`;
  }

  /** Pick a mark to see what is behind it: the marks become buttons that emit their index. */
  readonly isPickable = input(false);
  readonly picked = output<number>();

  protected pick(index: number, event?: Event): void {
    if (!this.isPickable()) {
      return;
    }
    // Space would scroll the page; Enter on an SVG mark would do nothing else either.
    event?.preventDefault();
    this.tip.set(null);
    this.picked.emit(index);
  }

  protected showTip(event: Event, column: StackedColumn): void {
    this.tip.set(tipAt(event, this.host.nativeElement, column.label, column.tip));
  }
}
