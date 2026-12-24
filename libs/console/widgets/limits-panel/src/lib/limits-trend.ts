import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { LimitsFormat, trendTableOf } from '@console/entities/runner-limits';
import { intlLocaleOf, localUsdOf } from '@console/shared/i18n';
import { Button, Icon, Monitor } from '@console/shared/ui';
import type { LimitStatus, LimitTrendDayDto, RunnerSpendDayDto } from '@shared/contracts';

const CHART_W = 280;
const CHART_H = 96;
const PAD = 8;

/** One line's path: a new `M` after every day without data, so a gap is never bridged. */
export function trendPathOf(values: readonly (number | null)[], max: number): string {
  const step = (CHART_W - PAD * 2) / Math.max(values.length - 1, 1);
  let path = '';
  let isDrawing = false;
  values.forEach((value, index) => {
    if (value === null) {
      isDrawing = false;
      return;
    }
    const x = PAD + index * step;
    const y = CHART_H - PAD - (Math.min(value, max) / max) * (CHART_H - PAD * 2);
    path += `${isDrawing ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
    isDrawing = true;
  });
  return path;
}

/**
 * The days a line cannot draw — a value with no data on either side, such as a new runner's first day — as
 * zero-length segments that the round cap of `.trend__dot` turns into a dot of its own (the mock's marker).
 */
export function trendDotsOf(values: readonly (number | null)[], max: number): string {
  const step = (CHART_W - PAD * 2) / Math.max(values.length - 1, 1);
  return values
    .map((value, index) => {
      const isLone =
        value !== null && (values[index - 1] ?? null) === null && (values[index + 1] ?? null) === null;
      if (!isLone) {
        return '';
      }
      const x = PAD + index * step;
      const y = CHART_H - PAD - (Math.min(value, max) / max) * (CHART_H - PAD * 2);
      return `M${x.toFixed(1)} ${y.toFixed(1)}h0`;
    })
    .join('');
}

const STATUS_CELLS: Readonly<Record<LimitStatus, string>> = {
  allowed: 'ok',
  allowed_warning: 'warning',
  rejected: 'rejected',
};

/**
 * A runner card's last seven days (#1326 UX §5.4, §5.5): the daily peak of «5 часов» and «Неделя» as two labelled lines
 * that break on a day without data, a status strip when only statuses came, or an API-key runner's daily spend as
 * bars. «Таблицей» swaps the picture for a real table; a one-sentence summary is there for screen readers.
 */
@Component({
  selector: 'tc-limits-trend',
  imports: [Button, Icon, Monitor],
  templateUrl: './limits-trend.html',
  styleUrl: './limits-trend.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LimitsTrend {
  private readonly format = inject(LimitsFormat);

  readonly runner = input.required<string>();
  readonly days = input<readonly LimitTrendDayDto[]>([]);
  /** An API-key runner's spend; with it the trend is bars of dollars. */
  readonly spend = input<readonly RunnerSpendDayDto[] | null>(null);

  protected readonly words = this.format.words;
  protected readonly isTable = signal(false);
  protected readonly table = computed(() => trendTableOf(this.days()));
  protected readonly width = CHART_W;
  protected readonly height = CHART_H;

  protected readonly max = computed(() =>
    Math.max(100, ...this.table().rows.flatMap((row) => [row.fiveHour ?? 0, row.sevenDay ?? 0])),
  );
  protected readonly fiveHourPath = computed(() =>
    trendPathOf(
      this.table().rows.map((row) => row.fiveHour),
      this.max(),
    ),
  );
  protected readonly sevenDayPath = computed(() =>
    trendPathOf(
      this.table().rows.map((row) => row.sevenDay),
      this.max(),
    ),
  );
  protected readonly fiveHourDots = computed(() =>
    trendDotsOf(
      this.table().rows.map((row) => row.fiveHour),
      this.max(),
    ),
  );
  protected readonly sevenDayDots = computed(() =>
    trendDotsOf(
      this.table().rows.map((row) => row.sevenDay),
      this.max(),
    ),
  );
  /** Columns without any percentage, shaded with the word «нет». */
  protected readonly gaps = computed(() => {
    const rows = this.table().rows;
    const step = (CHART_W - PAD * 2) / Math.max(rows.length - 1, 1);
    return rows.flatMap((row, index) =>
      row.fiveHour === null && row.sevenDay === null ? [{ x: PAD + index * step - step / 2, w: step }] : [],
    );
  });

  protected readonly bars = computed(() => {
    const spend = this.spend() ?? [];
    const top = Math.max(1, ...spend.map((day) => day.usd));
    const slot = (CHART_W - PAD * 2) / Math.max(spend.length, 1);
    return spend.map((day, index) => {
      const h = (day.usd / top) * (CHART_H - PAD * 2);
      return { x: PAD + index * slot + slot * 0.15, w: slot * 0.7, y: CHART_H - PAD - h, h };
    });
  });

  protected dayName(from: string): string {
    return new Intl.DateTimeFormat(intlLocaleOf(this.words().lang), { weekday: 'short' }).format(
      new Date(from),
    );
  }

  protected percentText(value: number | null): string {
    return value === null ? this.words().t('limits.trend.gap') : this.words().percent(value);
  }

  protected statusText(status: LimitStatus | null): string {
    return status === null
      ? this.words().t('limits.trend.gap')
      : this.words().status({ state: 'known', status });
  }

  protected cellOf(status: LimitStatus | null): string {
    return status === null ? 'none' : STATUS_CELLS[status];
  }

  protected usd(value: number): string {
    return localUsdOf(value, this.words().lang);
  }

  protected summary(): string {
    const words = this.words();
    const spend = this.spend();
    if (spend !== null) {
      const total = spend.reduce((sum, day) => sum + day.usd, 0);
      return words.t('limits.trend.srSpend', { runner: this.runner(), total: this.usd(total) });
    }
    const { peak, week } = this.table();
    if (peak === null) {
      return words.t('limits.trend.noData');
    }
    return words.t('limits.trend.sr', {
      runner: this.runner(),
      peak: words.percent(peak.percent),
      day: this.dayName(peak.from),
      from: week === null ? '—' : words.percent(week.from),
      to: week === null ? '—' : words.percent(week.to),
    });
  }
}
