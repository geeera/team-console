import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { kpiDeltaOf, type AnalyticsSlice } from '@console/entities/analytics';
import { Icon } from '@console/shared/ui';
import { ANALYTICS_GATE_ROLES, type AnalyticsDto } from '@shared/contracts';
import type { AnalyticsFormat } from '../analytics-format';
import { ColumnChart, type ColumnChartColumn } from '../charts/column-chart';
import { LineChart, type LineChartPoint } from '../charts/line-chart';
import { RankedBars, type RankedBarRow } from '../charts/ranked-bars';
import { AnalyticsCard } from './analytics-card';
import { AnalyticsTable, type AnalyticsTableRow } from './analytics-table';

/** The rework axis ends at 50 % (ticks 0 · 25 · 50, as designed) unless a bucket goes above it, then at 100 %. */
const REWORK_AXIS_HALF = 0.5;
/** The rounds chart sits in a third of the card on a Mac. */
const ROUNDS_WIDTH = 260;

/**
 * «Качество» (#783 S3): the rework rate per bucket, who sent work back, QA first time by the developer's model, and
 * rounds to merge. Counted from review verdicts (#1102); before the first one the section says so instead of zeros.
 */
@Component({
  selector: 'tc-quality-card',
  imports: [AnalyticsCard, AnalyticsTable, ColumnChart, Icon, LineChart, RankedBars],
  templateUrl: './quality-card.html',
  styleUrl: './card-blocks.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QualityCard {
  readonly data = input.required<AnalyticsDto>();
  readonly format = input.required<AnalyticsFormat>();
  readonly isTable = input(false);
  readonly isCompact = input(false);
  readonly tableToggled = output();
  /** A mark was picked: the dashboard opens the rows behind it. */
  readonly drilled = output<AnalyticsSlice>();

  protected readonly roundsWidth = ROUNDS_WIDTH;
  protected readonly quality = computed(() => this.data().quality);
  protected readonly hasVerdicts = computed(() => this.quality().since !== null);

  private rate(value: number | null): string {
    return value === null ? '—' : this.format().percent(value);
  }

  protected readonly reworkMax = computed(() =>
    Math.max(...this.quality().rework.map((point) => point.rate ?? 0)) <= REWORK_AXIS_HALF
      ? REWORK_AXIS_HALF
      : 1,
  );

  protected readonly reworkTicks = computed(() => {
    const max = this.reworkMax();
    return [0, max / 2, max].map((value) => ({ value, label: this.format().percent(value) }));
  });

  protected readonly reworkPoints = computed((): readonly LineChartPoint[] => {
    const data = this.data();
    const format = this.format();
    const title = format.translate('analytics.quality.reworkTitle');
    return data.quality.rework.map((point, i) => {
      const range = data.buckets[i] ?? { from: data.period.from, to: data.period.to };
      const prs = format.plural('analytics.quality.prs', point.prs);
      return {
        label: format.bucketLabel(range, data.period.bucketDays, this.isCompact()),
        value: point.rate,
        aria: `${format.bucketSpan(range, data.period.bucketDays)}: ${title} ${point.rate === null ? format.translate('analytics.noValue') : format.percent(point.rate)}, ${prs}`,
        tip: [
          { tone: 'check' as const, label: title, value: this.rate(point.rate) },
          { tone: null, label: format.translate('analytics.table.prs'), value: format.number(point.prs) },
        ],
      };
    });
  });

  protected readonly reworkEnd = computed(() => {
    const known = this.quality().rework.filter((point) => point.rate !== null);
    return this.rate(known[known.length - 1]?.rate ?? null);
  });

  protected readonly roleRows = computed((): readonly RankedBarRow[] => {
    const byRole = this.quality().reworkByRole;
    const max = Math.max(...ANALYTICS_GATE_ROLES.map((role) => byRole[role] ?? 0), Number.EPSILON);
    return ANALYTICS_GATE_ROLES.map((role) => ({
      name: this.format().translate(`analytics.quality.role.${role}`),
      share: (byRole[role] ?? 0) / max,
      valueText: this.rate(byRole[role]),
      tip: [
        {
          tone: 'check' as const,
          label: this.format().translate('analytics.quality.returnedShare'),
          value: this.rate(byRole[role]),
        },
      ],
    }));
  });

  protected readonly firstPassRows = computed((): readonly RankedBarRow[] =>
    this.quality().firstPassByModel.map((row) => ({
      name: this.format().model(row.key),
      share: row.value,
      valueText: this.format().percent(row.value),
      tip: [
        {
          tone: 'check' as const,
          label: this.format().translate('analytics.quality.firstPassTitle'),
          value: this.format().percent(row.value),
        },
        {
          tone: null,
          label: this.format().translate('analytics.table.prs'),
          value: this.format().number(row.count),
        },
      ],
    })),
  );

  protected readonly srRoles = computed(() => this.format().rankedSummary(this.roleRows()));
  protected readonly srFirstPass = computed(() => this.format().rankedSummary(this.firstPassRows()));

  protected readonly firstPassValue = computed(() => this.rate(this.quality().firstPassQa.value));

  private roundLabel(index: number): string {
    return index >= this.quality().rounds.length - 1
      ? this.format().translate('analytics.quality.roundsMore')
      : this.format().number(index + 1);
  }

  protected readonly roundColumns = computed((): readonly ColumnChartColumn[] => {
    const format = this.format();
    const rounds = this.quality().rounds;
    const total = rounds.reduce((sum, count) => sum + count, 0);
    const title = format.translate('analytics.quality.roundsTitle');
    return rounds.map((count, i) => {
      const label = this.roundLabel(i);
      const prs = format.plural('analytics.quality.prs', count);
      return {
        label,
        value: count,
        outline: 0,
        valueText: format.number(count),
        isStrong: false,
        aria: `${title} ${label}: ${prs}`,
        tip: [
          {
            tone: 'check' as const,
            label: format.translate('analytics.table.prs'),
            value: `${format.number(count)} · ${format.percent(total === 0 ? 0 : count / total)}`,
          },
        ],
      };
    });
  });

  protected readonly srRework = computed(() => {
    const data = this.data();
    const format = this.format();
    const delta = data.shortHistory ? null : kpiDeltaOf('rework', data.kpis.rework);
    return format.translate('analytics.quality.srRework', {
      rate: this.rate(data.kpis.rework.value),
      compare:
        delta === null
          ? format.translate('analytics.delta.none')
          : format.delta('rework', delta, data.range).sr,
    });
  });

  protected readonly srRounds = computed(() =>
    this.format().translate('analytics.quality.srRounds', {
      list: this.roundColumns()
        .map((column) => `${column.label}: ${column.valueText}`)
        .join(', '),
    }),
  );

  protected readonly reworkTable = computed((): readonly AnalyticsTableRow[] => {
    const data = this.data();
    const format = this.format();
    return data.quality.rework.map((point, i) => ({
      head: format.bucketSpan(
        data.buckets[i] ?? { from: data.period.from, to: data.period.to },
        data.period.bucketDays,
      ),
      cells: [this.rate(point.rate), format.number(point.prs)],
    }));
  });

  protected readonly columns = computed(() => {
    const t = (key: string): string => this.format().translate(key);
    return {
      rework: [t('analytics.table.bucket'), t('analytics.table.rate'), t('analytics.table.prs')],
      roles: [t('analytics.quality.whoReturned'), t('analytics.table.rate')],
      models: [t('analytics.quality.firstPassSub'), t('analytics.table.rate'), t('analytics.table.prs')],
      rounds: [t('analytics.quality.roundsTitle'), t('analytics.table.prs')],
    };
  });

  protected readonly roleTable = computed((): readonly AnalyticsTableRow[] =>
    this.roleRows().map((row) => ({ head: row.name, cells: [row.valueText] })),
  );

  protected readonly modelTable = computed((): readonly AnalyticsTableRow[] =>
    this.quality().firstPassByModel.map((row) => ({
      head: this.format().model(row.key),
      cells: [this.format().percent(row.value), this.format().number(row.count)],
    })),
  );

  protected readonly roundsTable = computed((): readonly AnalyticsTableRow[] =>
    this.roundColumns().map((column) => ({ head: column.label, cells: [column.valueText] })),
  );
}
