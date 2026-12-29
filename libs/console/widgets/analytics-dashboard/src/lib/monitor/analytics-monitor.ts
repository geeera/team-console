import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  DOCUMENT,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import type { KpiId, KpiTile } from '@console/entities/analytics';
import { Icon, Monitor, prefersReducedMotion } from '@console/shared/ui';
import type { AnalyticsRange } from '@shared/contracts';
import type { AnalyticsFormat } from '../analytics-format';
import { sparkOf } from '../charts/chart-geometry';

type Hue = 'plan' | 'ship' | 'build' | 'check';

const HUES: Readonly<Record<KpiId, Hue>> = {
  spend: 'plan',
  merged: 'ship',
  lead: 'build',
  rework: 'check',
  firstPass: 'check',
};
const SPARK_W = 120;
const SPARK_H = 32;
/** The count-up on arrival: long enough to read as motion, short enough not to delay the numbers. */
const COUNT_UP_MS = 900;

/**
 * The «Пульт» monitor of the analytics page (#783 S3): four numbers on the night screen, each with its change against
 * the previous period (an arrow and a word, never colour alone) and a sparkline in its family hue. The numbers count
 * up once on arrival and «Влито» lands on the merged tile when the page says the count is new; reduced motion (the
 * system's or the app's) shows the final numbers at once, with no stamp and a still colour field.
 */
@Component({
  selector: 'tc-analytics-monitor',
  imports: [Icon, Monitor],
  templateUrl: './analytics-monitor.html',
  styleUrl: './analytics-monitor.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-night' },
})
export class AnalyticsMonitor {
  private readonly document = inject(DOCUMENT);

  readonly tiles = input.required<readonly KpiTile[]>();
  readonly format = input.required<AnalyticsFormat>();
  readonly range = input.required<AnalyticsRange>();
  readonly caption = input.required<string>();
  /** A scope with a console-tracker project counts merged items; otherwise merged PRs. */
  readonly hasTracker = input(true);
  readonly isStamping = input(false);
  /** A number with rows behind it is a button that emits its tile (#1228); a locked or empty tile never is. */
  readonly isPickable = input(false);
  readonly picked = output<KpiId>();

  protected readonly progress = signal(1);
  private readonly isReduced = signal(prefersReducedMotion(this.document));
  protected readonly showsStamp = computed(() => this.isStamping() && !this.isReduced());

  protected readonly views = computed(() => {
    const format = this.format();
    const range = this.range();
    return this.tiles().map((tile) => {
      const spark = sparkOf(tile.spark, SPARK_W, SPARK_H);
      const label =
        tile.id === 'merged' && !this.hasTracker()
          ? format.translate('analytics.kpi.mergedPrs')
          : format.translate(`analytics.kpi.${tile.id}`);
      return {
        tile,
        label,
        hue: HUES[tile.id],
        delta:
          tile.delta === null ? null : { ...format.delta(tile.id, tile.delta, range), tone: tile.delta.tone },
        sparkLine: spark.line,
        sparkArea: spark.area,
        sparkEnd: spark.end,
      };
    });
  });

  constructor() {
    const view = this.document.defaultView;
    let frame = 0;
    // Each new set of numbers counts up once; the same numbers re-read are not new.
    effect(() => {
      this.tiles();
      untracked(() => {
        view?.cancelAnimationFrame(frame);
        if (view === null || this.isReduced()) {
          this.progress.set(1);
          return;
        }
        const start = view.performance.now();
        const step = (now: number): void => {
          const t = Math.min(1, (now - start) / COUNT_UP_MS);
          this.progress.set(1 - (1 - t) ** 3);
          if (t < 1) {
            frame = view.requestAnimationFrame(step);
          }
        };
        this.progress.set(0);
        frame = view.requestAnimationFrame(step);
      });
    });
    inject(DestroyRef).onDestroy(() => view?.cancelAnimationFrame(frame));
  }

  protected sparkLeft(x: number): number {
    return (x / SPARK_W) * 100;
  }

  protected sparkTop(y: number): number {
    return (y / SPARK_H) * 100;
  }
}
