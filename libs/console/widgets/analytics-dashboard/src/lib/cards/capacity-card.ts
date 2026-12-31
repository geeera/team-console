import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { AnalyticsSlice } from '@console/entities/analytics';
import { Icon, type IconName } from '@console/shared/ui';
import {
  ANALYTICS_OUTCOMES,
  type AnalyticsDto,
  type AnalyticsOutcome,
  type AnalyticsRunnerLoadDto,
} from '@shared/contracts';
import type { AnalyticsFormat } from '../analytics-format';
import { axisTicksOf, niceMax, tickDigitsOf } from '../charts/chart-geometry';
import { HeatScale, HeatStrip, type HeatCellTip } from '../charts/heat-strip';
import { LineChart, type LineChartPoint, type LineChartSeries } from '../charts/line-chart';
import { RankedBars, type RankedBarRow } from '../charts/ranked-bars';
import { AnalyticsCard } from './analytics-card';
import { AnalyticsTable, type AnalyticsTableRow } from './analytics-table';

const HOURS_PER_DAY = 24;

/** How a run ended, as an icon and a word: the colour only repeats them. */
const OUTCOME_LOOK: Readonly<Record<AnalyticsOutcome, { readonly icon: IconName; readonly tone: string }>> = {
  finished: { icon: 'check', tone: 'good' },
  failed: { icon: 'x', tone: 'bad' },
  lost: { icon: 'alert', tone: 'warn' },
  cancelled: { icon: 'minus', tone: 'quiet' },
};

interface RunnerStrip {
  readonly key: string;
  readonly name: string;
  readonly busyMinutes: readonly (readonly number[])[];
  readonly aria: string;
  readonly cellTip: (day: number, hour: number, minutes: number) => HeatCellTip;
}

/**
 * «Мощности» (#783 S4, #1164): time in the queue (median and p90), each runner's week × hour load, the peak of jobs
 * at once, and how runs ended. Runners are named as the run view names them: the owner reads their names, a member
 * «Раннер N» (the Worker leaves the names out of a member's answer).
 */
@Component({
  selector: 'tc-capacity-card',
  imports: [AnalyticsCard, AnalyticsTable, HeatScale, HeatStrip, Icon, LineChart, RankedBars],
  templateUrl: './capacity-card.html',
  styleUrl: './card-blocks.css',
  styles: `
    .heats {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(calc(var(--space-16) * 3), 1fr));
      gap: var(--space-4);
    }

    /* Two columns while an outcome fits its cell whole («Abgebrochen 0», #1649); one in a narrower block. */
    .outcomes {
      display: grid;
      grid-template-columns: repeat(
        auto-fill,
        minmax(max(min(100%, calc(var(--space-16) * 2.5)), calc((100% - var(--space-4)) / 2)), 1fr)
      );
      gap: var(--space-2) var(--space-4);
      margin: 0;
      padding: 0;
      list-style: none;
      font-size: var(--fs-sm);
    }

    .outcome {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      inline-size: 100%;
      margin: 0;
      padding: var(--space-1) var(--space-2);
      border: 0;
      border-radius: var(--r-sm);
      background: none;
      color: inherit;
      font: inherit;
      text-align: start;
      cursor: pointer;
    }

    .outcome:hover {
      background: var(--bg-sunken);
    }

    .outcome:focus-visible {
      outline: var(--focus-w) solid var(--focus);
    }

    .outcomes strong {
      margin-inline-start: auto;
      font-variant-numeric: tabular-nums;
    }

    .outcome--good tc-icon {
      color: var(--success-text);
    }

    .outcome--bad tc-icon {
      color: var(--danger-text);
    }

    .outcome--warn tc-icon {
      color: var(--warning-text);
    }

    .outcome--quiet tc-icon {
      color: var(--text-3);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CapacityCard {
  readonly data = input.required<AnalyticsDto>();
  readonly format = input.required<AnalyticsFormat>();
  readonly isTable = input(false);
  readonly isCompact = input(false);
  readonly tableToggled = output();
  /**
   * A queue point was picked: the dashboard opens the jobs queued in that bucket (#1228); an outcome, or a cell of a
   * runner's strip: the jobs that ended so, or ran there (#1242).
   */
  readonly drilled = output<AnalyticsSlice>();

  protected pickCell(runner: string, index: number): void {
    this.drilled.emit({
      metric: 'load',
      bucket: null,
      slot: { runner, day: Math.floor(index / HOURS_PER_DAY), hour: index % HOURS_PER_DAY },
    });
  }

  protected readonly capacity = computed(() => this.data().capacity);
  protected readonly weekdays = computed(() => this.format().weekdays());

  private minutes(value: number | null, digits = 0): string {
    return value === null ? '—' : this.format().minutes(value, digits);
  }

  protected readonly hasQueue = computed(() => this.capacity().queue.some((point) => point.jobs > 0));

  protected readonly queueMax = computed(() =>
    niceMax(
      Math.max(...this.capacity().queue.map((point) => point.p90Minutes ?? point.medianMinutes ?? 0), 0),
    ),
  );

  protected readonly queueTicks = computed(() => {
    const ticks = axisTicksOf(this.queueMax());
    const digits = tickDigitsOf(ticks);
    return ticks.map((value) => ({ value, label: this.format().number(value, digits) }));
  });

  protected readonly queuePoints = computed((): readonly LineChartPoint[] => {
    const data = this.data();
    const format = this.format();
    const median = format.translate('analytics.capacity.median');
    const p90 = format.translate('analytics.capacity.p90');
    return data.capacity.queue.map((point, i) => {
      const range = data.buckets[i] ?? { from: data.period.from, to: data.period.to };
      const jobs = format.plural('analytics.capacity.jobs', point.jobs);
      return {
        label: format.bucketLabel(range, data.period.bucketDays, this.isCompact()),
        value: point.medianMinutes,
        aria: `${format.bucketSpan(range, data.period.bucketDays)}: ${median} ${this.minutes(point.medianMinutes, 1)}, ${p90} ${this.minutes(point.p90Minutes)}, ${jobs}`,
        tip: [
          { tone: 'check' as const, label: median, value: this.minutes(point.medianMinutes, 1) },
          { tone: 'plan' as const, label: p90, value: this.minutes(point.p90Minutes) },
          { tone: null, label: format.translate('analytics.table.jobs'), value: format.number(point.jobs) },
        ],
      };
    });
  });

  private lastKnown(values: readonly (number | null)[]): number | null {
    const known = values.filter((value): value is number => value !== null);
    return known[known.length - 1] ?? null;
  }

  protected readonly medianEnd = computed(() => {
    const last = this.lastKnown(this.capacity().queue.map((point) => point.medianMinutes));
    return last === null
      ? ''
      : `${this.format().translate('analytics.capacity.median')} ${this.format().number(last, 1)}`;
  });

  protected readonly p90Line = computed((): LineChartSeries => {
    const values = this.capacity().queue.map((point) => point.p90Minutes);
    const last = this.lastKnown(values);
    return {
      values,
      tone: 'plan',
      endText:
        last === null
          ? ''
          : `${this.format().translate('analytics.capacity.p90')} ${this.format().number(last)}`,
    };
  });

  protected readonly queueSub = computed(() =>
    this.format().translate('analytics.capacity.queueSub', {
      median: this.minutes(this.capacity().queueMedianMinutes.value, 1),
      p90: this.minutes(this.capacity().queueP90Minutes),
    }),
  );

  protected readonly srQueue = computed(() => {
    const data = this.data();
    const format = this.format();
    return format.translate('analytics.capacity.srQueue', {
      median: this.minutes(data.capacity.queueMedianMinutes.value, 1),
      p90: this.minutes(data.capacity.queueP90Minutes),
    });
  });

  private busiestOf(runner: AnalyticsRunnerLoadDto): { day: number; hour: number; minutes: number } {
    let best = { day: 0, hour: 0, minutes: 0 };
    runner.busyMinutes.forEach((hours, day) =>
      hours.forEach((minutes, hour) => {
        if (minutes > best.minutes) {
          best = { day, hour, minutes };
        }
      }),
    );
    return best;
  }

  protected readonly strips = computed((): readonly RunnerStrip[] => {
    const format = this.format();
    const weekdays = this.weekdays();
    return this.capacity().runners.map((runner) => {
      const name = format.runner(runner);
      const busiest = this.busiestOf(runner);
      return {
        key: runner.key,
        name,
        busyMinutes: runner.busyMinutes,
        aria:
          busiest.minutes === 0
            ? format.translate('analytics.capacity.srIdle', { runner: name })
            : format.translate('analytics.capacity.srStrip', {
                runner: name,
                day: weekdays[busiest.day] ?? '',
                hour: format.hour(busiest.hour),
                minutes: format.minutes(busiest.minutes),
              }),
        cellTip: (day, hour, minutes) => ({
          title: `${name} · ${weekdays[day] ?? ''} ${format.hour(hour)}`,
          rows: [
            {
              tone: 'build',
              label: format.translate('analytics.capacity.busy'),
              value: format.minutes(minutes),
            },
          ],
        }),
      };
    });
  });

  private readonly totals = computed(() =>
    this.capacity().runners.map((runner) =>
      runner.busyMinutes.reduce((sum, hours) => sum + hours.reduce((day, value) => day + value, 0), 0),
    ),
  );

  protected readonly srLoad = computed(() => {
    const totals = this.totals();
    const runner = this.capacity().runners[totals.indexOf(Math.max(...totals))];
    return runner === undefined
      ? ''
      : this.format().translate('analytics.capacity.srLoad', { runner: this.format().runner(runner) });
  });

  /** «Пик одновременно: 2 из 3» against the plan's limit (#1228); without a limit, the peak alone. */
  protected readonly peakTitle = computed(() => {
    const { peak, limit } = this.capacity();
    const format = this.format();
    return limit === null
      ? format.translate('analytics.capacity.peak', { n: format.number(peak) })
      : format.translate('analytics.capacity.peakOf', {
          n: format.number(peak),
          limit: format.number(limit),
        });
  });

  protected readonly peakRows = computed((): readonly RankedBarRow[] => {
    const runners = this.capacity().runners;
    const max = Math.max(...runners.map((runner) => runner.peak), 0);
    return runners.map((runner) => ({
      name: this.format().runner(runner),
      share: max === 0 ? 0 : runner.peak / max,
      valueText: this.format().number(runner.peak),
      tip: [
        {
          tone: 'build',
          label: this.format().translate('analytics.capacity.peakShort'),
          value: this.format().number(runner.peak),
        },
      ],
    }));
  });

  protected readonly srPeak = computed(() => this.format().rankedSummary(this.peakRows()));

  private readonly outcomeTotal = computed(() =>
    ANALYTICS_OUTCOMES.reduce((sum, outcome) => sum + this.capacity().outcomes[outcome], 0),
  );

  protected readonly outcomes = computed(() =>
    ANALYTICS_OUTCOMES.map((outcome) => ({
      outcome,
      icon: OUTCOME_LOOK[outcome].icon,
      tone: OUTCOME_LOOK[outcome].tone,
      label: this.format().translate(`analytics.capacity.outcome.${outcome}`),
      count: this.format().number(this.capacity().outcomes[outcome]),
    })),
  );

  protected readonly successRate = computed(() => {
    const total = this.outcomeTotal();
    return total === 0
      ? this.format().translate('analytics.capacity.noRuns')
      : this.format().translate('analytics.capacity.success', {
          rate: this.format().percent(this.capacity().outcomes.finished / total),
        });
  });

  protected readonly columns = computed(() => {
    const t = (key: string): string => this.format().translate(key);
    return {
      queue: [
        t('analytics.table.bucket'),
        t('analytics.capacity.median'),
        t('analytics.capacity.p90'),
        t('analytics.table.jobs'),
      ],
      load: [t('analytics.capacity.runner'), ...this.weekdays()],
      peaks: [t('analytics.capacity.runner'), t('analytics.capacity.peakShort')],
      outcomes: [t('analytics.capacity.outcomesTitle'), t('analytics.table.jobs')],
    };
  });

  protected readonly queueTable = computed((): readonly AnalyticsTableRow[] => {
    const data = this.data();
    const format = this.format();
    return data.capacity.queue.map((point, i) => ({
      head: format.bucketSpan(
        data.buckets[i] ?? { from: data.period.from, to: data.period.to },
        data.period.bucketDays,
      ),
      cells: [
        this.minutes(point.medianMinutes, 1),
        this.minutes(point.p90Minutes),
        format.number(point.jobs),
      ],
    }));
  });

  /** Average busy minutes per hour of each weekday: the strip's 24 cells of a row in one number. */
  protected readonly loadTable = computed((): readonly AnalyticsTableRow[] =>
    this.capacity().runners.map((runner) => ({
      head: this.format().runner(runner),
      cells: runner.busyMinutes.map((hours) =>
        this.format().minutes(hours.reduce((sum, value) => sum + value, 0) / HOURS_PER_DAY, 1),
      ),
    })),
  );

  protected readonly peakTable = computed((): readonly AnalyticsTableRow[] =>
    this.peakRows().map((row) => ({ head: row.name, cells: [row.valueText] })),
  );

  protected readonly outcomeTable = computed((): readonly AnalyticsTableRow[] =>
    this.outcomes().map((row) => ({ head: row.label, cells: [row.count] })),
  );
}
