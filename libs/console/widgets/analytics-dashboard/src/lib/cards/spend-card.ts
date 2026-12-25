import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { analyticsRowLinkOf, kpiDeltaOf, type AnalyticsSlice } from '@console/entities/analytics';
import { teamLimitsLinkOf } from '@console/entities/team-config';
import { Button, Icon } from '@console/shared/ui';
import {
  ANALYTICS_FAMILIES,
  type AnalyticsDto,
  type AnalyticsRankDto,
  type AnalyticsStageSpendDto,
} from '@shared/contracts';
import type { AnalyticsFormat } from '../analytics-format';
import type { TipRow } from '../charts/chart-tip';
import { RankedBars, type RankedBarRow } from '../charts/ranked-bars';
import { StackedColumns, type StackedColumn } from '../charts/stacked-columns';
import { AnalyticsCard } from './analytics-card';
import { AnalyticsTable, type AnalyticsTableRow } from './analytics-table';

/**
 * «Расходы» (#783 S4, #1164): spend by work family per bucket, by model, by project on the account scope, and the
 * cost of a merged item with the five dearest. The account owner's alone: anyone else gets one locked line, and the
 * Worker has already left the money out of their answer (`cost: null`), so nothing here can show a zero for it.
 * Subscription money is the CLI's API-equivalent and says so.
 */
@Component({
  selector: 'tc-spend-card',
  imports: [AnalyticsCard, AnalyticsTable, Button, Icon, RankedBars, RouterLink, StackedColumns],
  templateUrl: './spend-card.html',
  styleUrl: './card-blocks.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SpendCard {
  readonly data = input.required<AnalyticsDto>();
  readonly format = input.required<AnalyticsFormat>();
  readonly isTable = input(false);
  readonly isCompact = input(false);
  readonly tableToggled = output();
  /** A mark was picked: the dashboard opens the rows behind it. */
  readonly drilled = output<AnalyticsSlice>();
  /** A project of «По проектам» was picked: the page narrows the scope to it. */
  readonly projectPicked = output<string>();

  protected readonly families = ANALYTICS_FAMILIES;
  protected readonly isByProject = signal(false);

  /** `null` for anyone who may not see money: the section is then the locked line and nothing else. */
  protected readonly cost = computed(() => (this.data().costVisible ? this.data().cost : null));
  protected readonly canSplitByProject = computed(
    () => this.data().scope.project === null && (this.cost()?.byProject.length ?? 0) > 1,
  );
  protected readonly showsByProject = computed(() => this.isByProject() && this.canSplitByProject());

  protected readonly familyNames = computed(() =>
    ANALYTICS_FAMILIES.map((family) => this.format().translate(`analytics.spend.family.${family}`)),
  );

  /** A family's name; a key outside the contract's families (a newer Worker) as it is. */
  private familyName(family: string): string {
    const index = (ANALYTICS_FAMILIES as readonly string[]).indexOf(family);
    return this.familyNames()[index] ?? family;
  }

  private shareOf(rank: readonly AnalyticsRankDto[], key: string): number {
    return rank.find((row) => row.key === key)?.share ?? 0;
  }

  /** «по ценам API · подписка», or «включая эквивалент подписки: Ledger» when the totals mix both. */
  protected readonly moneyNote = computed(() => {
    const data = this.data();
    const format = this.format();
    if (data.accessSources === 'subscription') {
      return format.translate('analytics.spend.subscription');
    }
    if (data.accessSources !== 'mixed') {
      return '';
    }
    const names = data.projects
      .filter((project) => project.accessSource === 'subscription')
      .map((project) => project.name)
      .join(', ');
    return format.translate('analytics.spend.mixed', { projects: names });
  });

  /** «Бюджет проекта» (#1547 P1-4), only on a single project's own scope — «По проектам» has no one budget to open. */
  protected readonly budgetLink = computed(() => {
    const slug = this.data().scope.project;
    return slug === null ? null : teamLimitsLinkOf(slug);
  });

  /** Jobs ran and none reported a cost: the sum is unknown, not zero (#1562). */
  private readonly isSpendUnknown = computed(
    () => (this.cost()?.missingJobs ?? 0) > 0 && (this.data().kpis.spend?.value ?? 0) === 0,
  );

  protected readonly total = computed(() => this.format().usd(this.data().kpis.spend?.value ?? 0));

  protected readonly legend = computed(() => {
    const families = this.cost()?.families ?? [];
    return ANALYTICS_FAMILIES.map((family) => ({
      family,
      name: this.familyName(family),
      share: this.format().percent(this.shareOf(families, family)),
    }));
  });

  protected readonly columns = computed((): readonly StackedColumn[] => {
    const data = this.data();
    const format = this.format();
    return (this.cost()?.byFamily ?? []).map((bucket, i) => {
      const range = data.buckets[i] ?? { from: data.period.from, to: data.period.to };
      const values = ANALYTICS_FAMILIES.map((family) => bucket[family]);
      const total = values.reduce((sum, value) => sum + value, 0);
      const span = format.bucketSpan(range, data.period.bucketDays);
      const tip: TipRow[] = [
        ...ANALYTICS_FAMILIES.map((family) => ({
          tone: family,
          label: this.familyName(family),
          value: format.usd(bucket[family]),
        })),
        { tone: null, label: format.translate('analytics.total'), value: format.usd(total) },
      ];
      return {
        label: format.bucketLabel(range, data.period.bucketDays, this.isCompact()),
        values,
        valueText: format.usd(total),
        aria: `${span}: ${tip.map((row) => `${row.label} ${row.value}`).join(', ')}`,
        tip,
      };
    });
  });

  protected readonly formatTick = computed(() => {
    const format = this.format();
    return (usd: number, digits: number): string => (digits === 0 ? format.usd(usd) : format.usdCents(usd));
  });

  protected readonly srSpend = computed(() => {
    if (this.isSpendUnknown()) {
      return this.chartSub();
    }
    const data = this.data();
    const format = this.format();
    const spend = data.kpis.spend;
    const delta = spend === null || data.shortHistory ? null : kpiDeltaOf('spend', spend);
    const top = this.cost()?.families[0];
    return format.translate('analytics.spend.srSpend', {
      total: this.total(),
      compare:
        delta === null
          ? format.translate('analytics.delta.none')
          : format.delta('spend', delta, data.range).sr,
      family: top === undefined ? '—' : this.familyName(top.key),
      share: format.percent(top?.share ?? 0),
    });
  });

  private rankRowOf(row: AnalyticsRankDto, name: string, max: number): RankedBarRow {
    const format = this.format();
    return {
      name,
      share: max === 0 ? 0 : row.value / max,
      valueText: `${format.usd(row.value)} · ${format.percent(row.share)}`,
      tip: [
        { tone: 'other', label: format.translate('analytics.table.share'), value: format.percent(row.share) },
        { tone: null, label: format.translate('analytics.table.jobs'), value: format.number(row.count) },
      ],
    };
  }

  protected readonly modelRows = computed((): readonly RankedBarRow[] => {
    const rows = this.cost()?.byModel ?? [];
    const max = Math.max(...rows.map((row) => row.value), 0);
    return rows.map((row) => this.rankRowOf(row, this.format().model(row.key), max));
  });

  private stageName(key: string): string {
    return this.format().translate(`cost.stage.${key}`);
  }

  /** A stage's money: a floor, or «—» when its jobs reported none (#1562). */
  private stageValue(row: AnalyticsStageSpendDto): string {
    const format = this.format();
    if (row.value === 0 && row.missing > 0) {
      return '—';
    }
    const value = format.usd(row.value);
    return row.missing > 0 ? format.translate('analytics.spend.atLeastAria', { usd: value }) : value;
  }

  protected readonly stageRows = computed((): readonly RankedBarRow[] => {
    const rows = this.cost()?.byStage ?? [];
    const max = Math.max(...rows.map((row) => row.value), 0);
    return rows.map((row) => {
      const bar = this.rankRowOf(row, this.stageName(row.key), max);
      const value = this.stageValue(row);
      if (row.missing === 0) {
        return bar;
      }
      return row.value === 0
        ? {
            ...bar,
            valueText: value,
            valueSpoken: this.format().translate('analytics.spend.unknownAria'),
            // Its share would read «0 %».
            tip: [],
          }
        : { ...bar, valueText: `${value} · ${this.format().percent(row.share)}` };
    });
  });
  protected readonly srStages = computed(() => this.format().rankedSummary(this.stageRows()));

  /** «На доработки — 21 % расходов по задачам»; nothing while rework ran and none of it reported a cost. */
  protected readonly reworkSub = computed(() => {
    const rows = this.cost()?.byStage ?? [];
    const rework = rows.find((row) => row.key === 'rework');
    const isKnown = rework === undefined || rework.missing === 0 || rework.value > 0;
    return rows.some((row) => row.value > 0) && isKnown
      ? this.format().translate('analytics.spend.byStageSub', {
          share: this.format().percent(rework?.share ?? 0),
        })
      : null;
  });

  protected readonly sharedNote = computed(() => {
    const shared = this.cost()?.sharedUsd ?? 0;
    return shared > 0
      ? this.format().translate('analytics.spend.shared', { usd: this.format().usdCents(shared) })
      : null;
  });

  protected readonly chartSub = computed(() => {
    if (this.isSpendUnknown()) {
      return this.format().translate('analytics.spend.unknownAria');
    }
    return this.format().translate(
      (this.cost()?.missingJobs ?? 0) > 0 ? 'analytics.spend.chartSubAtLeast' : 'analytics.spend.chartSub',
      { total: this.total() },
    );
  });

  private projectName(slug: string): string {
    return this.data().projects.find((project) => project.slug === slug)?.name ?? slug;
  }

  protected readonly projectRows = computed((): readonly RankedBarRow[] => {
    const rows = this.cost()?.byProject ?? [];
    const max = Math.max(...rows.map((row) => row.value), 0);
    return rows.map((row) => this.rankRowOf(row, this.projectName(row.key), max));
  });

  protected readonly srModels = computed(() => this.format().rankedSummary(this.modelRows()));
  protected readonly srProjects = computed(() => this.format().rankedSummary(this.projectRows()));

  protected readonly costPerItem = computed(() => {
    const value = this.cost()?.costPerItem.value ?? null;
    return value === null ? '—' : this.format().usdCents(value);
  });

  protected readonly topItems = computed(() =>
    (this.cost()?.topItems ?? []).map((row) => ({
      key: row.key,
      title: row.title,
      value: this.format().cost(row.cost, row.costMissing),
      link: analyticsRowLinkOf(row),
    })),
  );

  protected toggleByProject(): void {
    this.isByProject.update((value) => !value);
  }

  protected pickProject(index: number): void {
    const slug = this.cost()?.byProject[index]?.key;
    if (slug !== undefined) {
      this.projectPicked.emit(slug);
    }
  }

  protected readonly tableColumns = computed(() => {
    const t = (key: string): string => this.format().translate(key);
    const rank = [t('analytics.table.value'), t('analytics.table.share'), t('analytics.table.jobs')];
    return {
      spend: [t('analytics.table.bucket'), ...this.familyNames(), t('analytics.table.total')],
      stage: [t('analytics.spend.byStage'), ...rank],
      model: [t('analytics.spend.byModel'), ...rank],
      project: [t('analytics.spend.byProject'), ...rank],
      top: [t('analytics.spend.topItems'), t('analytics.table.value')],
    };
  });

  protected readonly spendTable = computed((): readonly AnalyticsTableRow[] => {
    const data = this.data();
    const format = this.format();
    return (this.cost()?.byFamily ?? []).map((bucket, i) => {
      const values = ANALYTICS_FAMILIES.map((family) => bucket[family]);
      return {
        head: format.bucketSpan(
          data.buckets[i] ?? { from: data.period.from, to: data.period.to },
          data.period.bucketDays,
        ),
        cells: [...values, values.reduce((sum, value) => sum + value, 0)].map((value) => format.usd(value)),
      };
    });
  });

  private rankTable(rows: readonly AnalyticsRankDto[], nameOf: (key: string) => string): AnalyticsTableRow[] {
    const format = this.format();
    return rows.map((row) => ({
      head: nameOf(row.key),
      cells: [format.usd(row.value), format.percent(row.share), format.number(row.count)],
    }));
  }

  protected readonly stageTable = computed((): readonly AnalyticsTableRow[] =>
    (this.cost()?.byStage ?? []).map((row) => ({
      head: this.stageName(row.key),
      cells: [
        this.stageValue(row),
        row.value === 0 && row.missing > 0 ? '—' : this.format().percent(row.share),
        this.format().number(row.count),
      ],
    })),
  );
  protected readonly modelTable = computed(() =>
    this.rankTable(this.cost()?.byModel ?? [], (key) => this.format().model(key)),
  );
  protected readonly projectTable = computed(() =>
    this.rankTable(this.cost()?.byProject ?? [], (key) => this.projectName(key)),
  );
  protected readonly topTable = computed((): readonly AnalyticsTableRow[] =>
    this.topItems().map((row) => ({
      head: `${row.key} ${row.title}`,
      cells: [row.value.spoken ?? row.value.text],
    })),
  );
}
