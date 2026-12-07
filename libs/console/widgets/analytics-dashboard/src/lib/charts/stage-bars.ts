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
import { stageBarsOf, tickDigitsOf } from './chart-geometry';
import { ChartTip, tipAt, type ChartTipView, type ChartTone, type TipRow } from './chart-tip';

export interface StageBarRow {
  /** The bucket on the axis («24–29 нояб.»). */
  readonly label: string;
  /** One value per series, in the order of `tones`. */
  readonly values: readonly number[];
  /** The total after the bar; empty for a bucket with nothing in it. */
  readonly valueText: string;
  /** The mark's accessible name: every number the tooltip shows. */
  readonly aria: string;
  readonly tip: readonly TipRow[];
}

const BOX = { mac: { width: 600, labelW: 96 }, phone: { width: 300, labelW: 48 } } as const;

/**
 * Horizontal bars stacked by series, one row per bucket (the lead time by stage, #783 Поставка). Every row is a
 * keyboard stop with a tooltip on hover and focus; the values themselves are in the card's table twin.
 */
@Component({
  selector: 'tc-stage-bars',
  imports: [ChartTip],
  template: `
    <svg
      class="chart-svg"
      [attr.viewBox]="'0 0 ' + box().width + ' ' + geometry().height"
      role="group"
      [attr.aria-label]="label()"
    >
      @for (tick of geometry().ticks; track $index) {
        <line
          class="chart-grid"
          [attr.x1]="tick.x"
          [attr.x2]="tick.x"
          y1="4"
          [attr.y2]="geometry().axisY - 6"
        />
        <text class="chart-axis" [attr.x]="tick.x" [attr.y]="geometry().axisY + 8" text-anchor="middle">
          {{ formatTick()(tick.value, tickDigits()) }}
        </text>
      }
      @for (row of rows(); track $index; let i = $index) {
        @if (geometry().rows[i]; as bar) {
          <g [style.--chart-i]="i">
            <text class="chart-axis" [attr.x]="box().labelW - 8" [attr.y]="bar.midY + 4" text-anchor="end">
              {{ row.label }}
            </text>
            @for (segment of bar.segments; track segment.series) {
              <path class="chart-m chart-grow-x" [class]="toneClassOf(segment.series)" [attr.d]="segment.d" />
            }
            @if (bar.total > 0) {
              <text class="chart-value" [attr.x]="bar.endX + 6" [attr.y]="bar.midY + 4">
                {{ row.valueText }}
              </text>
            }
            <rect
              class="chart-hit"
              [attr.x]="box().labelW - 4"
              [attr.y]="bar.y - 5"
              [attr.width]="geometry().plotW + 56"
              [attr.height]="barH + 10"
              tabindex="0"
              [attr.role]="isPickable() ? 'button' : 'img'"
              [attr.aria-label]="row.aria"
              (click)="pick(i)"
              (keydown.enter)="pick(i, $event)"
              (keydown.space)="pick(i, $event)"
              (mousemove)="showTip($event, row)"
              (focus)="showTip($event, row)"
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
export class StageBars {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly label = input.required<string>();
  readonly rows = input.required<readonly StageBarRow[]>();
  readonly tones = input.required<readonly ChartTone[]>();
  /** A tick's label, given the digits every tick needs to stay distinct (#1221). */
  readonly formatTick = input<(value: number, digits: number) => string>((value) => String(value));
  readonly isCompact = input(false);

  protected readonly barH = 14;
  protected readonly tip = signal<ChartTipView | null>(null);
  protected readonly box = computed(() => (this.isCompact() ? BOX.phone : BOX.mac));
  protected readonly geometry = computed(() =>
    stageBarsOf(
      this.rows().map((row) => row.values),
      { ...this.box(), valueW: 52, rowH: this.rows().length > 10 ? 20 : 26, barH: this.barH, top: 8 },
    ),
  );

  protected readonly tickDigits = computed(() =>
    tickDigitsOf(this.geometry().ticks.map((tick) => tick.value)),
  );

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

  protected showTip(event: Event, row: StageBarRow): void {
    this.tip.set(tipAt(event, this.host.nativeElement, row.label, row.tip));
  }
}
