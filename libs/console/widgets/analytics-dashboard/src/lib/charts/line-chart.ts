import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  signal,
} from '@angular/core';
import { isAxisLabelShown, linePathOf } from './chart-geometry';
import { ChartTip, tipAt, type ChartTipView, type ChartTone, type TipRow } from './chart-tip';

export interface LineChartPoint {
  readonly label: string;
  /** `null`: nothing to measure in the bucket — a gap in the line, never a zero. */
  readonly value: number | null;
  readonly aria: string;
  readonly tip: readonly TipRow[];
}

export interface LineChartTick {
  readonly value: number;
  readonly label: string;
}

const BOX = {
  mac: { width: 600, labels: 8 },
  phone: { width: 300, labels: 4 },
} as const;
const HEIGHT = 150;
const PAD = { top: 14, bottom: 24, left: 40, right: 48 } as const;

/** A line with its area over equally spaced buckets, the last value at its end (the rework rate, #783 Качество). */
@Component({
  selector: 'tc-line-chart',
  imports: [ChartTip],
  template: `
    <svg
      class="chart-svg"
      [attr.viewBox]="'0 0 ' + box().width + ' ' + height"
      role="group"
      [attr.aria-label]="label()"
    >
      @for (tick of tickYs(); track $index) {
        <line
          class="chart-grid"
          [attr.x1]="pad.left"
          [attr.x2]="box().width - pad.right + 8"
          [attr.y1]="tick.y"
          [attr.y2]="tick.y"
        />
        <text class="chart-axis" [attr.x]="pad.left - 6" [attr.y]="tick.y + 4" text-anchor="end">
          {{ tick.label }}
        </text>
      }
      <path class="line__area" [class]="'chart-m--' + tone()" [attr.d]="path().area" />
      <path class="line__line" [class]="'chart-m--' + tone()" [attr.d]="path().line" />
      @if (path().end; as end) {
        <circle class="line__dot" [class]="'chart-m--' + tone()" [attr.cx]="end.x" [attr.cy]="end.y" r="4" />
        <text class="chart-value" [attr.x]="end.x + 8" [attr.y]="end.y + 4">{{ endText() }}</text>
      }
      @for (point of points(); track $index; let i = $index) {
        @if (isAxisLabelShown(i, points().length, box().labels)) {
          <text class="chart-axis" [attr.x]="xOf(i)" [attr.y]="height - 8" text-anchor="middle">
            {{ point.label }}
          </text>
        }
        <rect
          class="chart-hit"
          [attr.x]="xOf(i) - band() / 2"
          y="0"
          [attr.width]="band()"
          [attr.height]="height - pad.bottom"
          tabindex="0"
          role="img"
          [attr.aria-label]="point.aria"
          (mousemove)="showTip($event, point)"
          (focus)="showTip($event, point)"
          (mouseleave)="tip.set(null)"
          (blur)="tip.set(null)"
        />
      }
    </svg>
    <tc-chart-tip [tip]="tip()" />
  `,
  styleUrl: './chart.css',
  styles: `
    .line__area {
      fill: var(--chart-c);
      opacity: 0.14;
    }

    .line__line {
      fill: none;
      stroke: var(--chart-c);
      stroke-width: 2;
      stroke-linecap: round;
      stroke-linejoin: round;
      filter: drop-shadow(0 0 var(--space-1) var(--chart-c));
    }

    .line__dot {
      fill: var(--chart-c);
      stroke: var(--night-surface);
      stroke-width: 2;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LineChart {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly label = input.required<string>();
  readonly points = input.required<readonly LineChartPoint[]>();
  readonly tone = input<ChartTone>('check');
  readonly max = input.required<number>();
  readonly ticks = input.required<readonly LineChartTick[]>();
  readonly endText = input('');
  readonly isCompact = input(false);

  protected readonly height = HEIGHT;
  protected readonly pad = PAD;
  protected readonly isAxisLabelShown = isAxisLabelShown;
  protected readonly tip = signal<ChartTipView | null>(null);
  protected readonly box = computed(() => (this.isCompact() ? BOX.phone : BOX.mac));
  private readonly plot = computed(() => ({
    width: this.box().width,
    height: HEIGHT,
    ...PAD,
    max: this.max(),
  }));
  protected readonly path = computed(() =>
    linePathOf(
      this.points().map((point) => point.value),
      this.plot(),
    ),
  );
  protected readonly band = computed(
    () => (this.box().width - PAD.left - PAD.right) / Math.max(this.points().length, 1),
  );
  protected readonly tickYs = computed(() => {
    const base = HEIGHT - PAD.bottom;
    return this.ticks().map((tick) => ({
      label: tick.label,
      y: base - ((base - PAD.top) * Math.min(tick.value, this.max())) / (this.max() || 1),
    }));
  });

  protected xOf(index: number): number {
    const steps = Math.max(this.points().length - 1, 1);
    const plotW = this.box().width - PAD.left - PAD.right;
    return PAD.left + (this.points().length === 1 ? plotW : (plotW * index) / steps);
  }

  protected showTip(event: Event, point: LineChartPoint): void {
    this.tip.set(tipAt(event, this.host.nativeElement, point.label, point.tip));
  }
}
