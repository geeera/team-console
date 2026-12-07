import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { daysOfHours, kpiDeltaOf, type AnalyticsSlice } from '@console/entities/analytics';
import { Icon } from '@console/shared/ui';
import type { AnalyticsDto } from '@shared/contracts';
import type { AnalyticsFormat } from '../analytics-format';
import { ColumnChart, type ColumnChartColumn } from '../charts/column-chart';
import type { ChartTone } from '../charts/chart-tip';
import { StageBars, type StageBarRow } from '../charts/stage-bars';
import { AnalyticsCard } from './analytics-card';
import { AnalyticsTable, type AnalyticsTableRow } from './analytics-table';

const STAGES = ['wait', 'build', 'review'] as const;
/** The lead-time stages on the team graph's families: the queue is planning, building is building, review is checks. */
const STAGE_TONES: readonly ChartTone[] = ['plan', 'build', 'check'];

/**
 * «Поставка» (#783 S3): time from approval to merge by stage per bucket, and items merged per sprint with the
 * carried-over ones outlined. A scope with no project on the console tracker says why it has neither, never zeros.
 */
@Component({
  selector: 'tc-delivery-card',
  imports: [AnalyticsCard, AnalyticsTable, ColumnChart, Icon, StageBars],
  templateUrl: './delivery-card.html',
  styleUrl: './card-blocks.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DeliveryCard {
  readonly data = input.required<AnalyticsDto>();
  readonly format = input.required<AnalyticsFormat>();
  readonly isTable = input(false);
  readonly isCompact = input(false);
  readonly tableToggled = output();
  /** A mark was picked: the dashboard opens the rows behind it. */
  readonly drilled = output<AnalyticsSlice>();

  protected readonly stageTones = STAGE_TONES;
  protected readonly delivery = computed(() => this.data().delivery);
  protected readonly stageNames = computed(() =>
    STAGES.map((stage) => this.format().translate(`analytics.delivery.stage.${stage}`)),
  );

  /** A sprint column opens that sprint's done items, in its own project even on the account scope (#1228). */
  protected drillSprint(index: number): void {
    const sprint = this.delivery()?.sprints[index];
    if (sprint !== undefined) {
      this.drilled.emit({
        metric: 'lead-time',
        bucket: null,
        sprint: { project: sprint.project, number: sprint.number },
      });
    }
  }

  /** Who the «not available» note is about: the project in scope, or the whole account. */
  protected readonly unavailableBody = computed(() => {
    const data = this.data();
    const slug = data.scope.project;
    const name = data.projects.find((project) => project.slug === slug)?.name ?? slug;
    return name === null
      ? this.format().translate('analytics.delivery.unavailableBodyAll')
      : this.format().translate('analytics.delivery.unavailableBody', { project: name });
  });

  protected readonly hasItems = computed(() =>
    (this.delivery()?.leadTime ?? []).some((bucket) => bucket.items > 0),
  );

  protected readonly leadRows = computed((): readonly StageBarRow[] => {
    const format = this.format();
    const data = this.data();
    const names = this.stageNames();
    return (data.delivery?.leadTime ?? []).map((bucket, i) => {
      const range = data.buckets[i] ?? { from: data.period.from, to: data.period.to };
      const hours = [bucket.waitHours ?? 0, bucket.buildHours ?? 0, bucket.reviewHours ?? 0];
      const total = hours.reduce((sum, value) => sum + value, 0);
      const span = format.bucketSpan(range, data.period.bucketDays);
      const items = format.plural('analytics.delivery.items', bucket.items);
      return {
        label: format.bucketLabel(range, data.period.bucketDays, this.isCompact()),
        values: hours.map(daysOfHours),
        valueText: format.number(daysOfHours(total), 1),
        aria: `${span}: ${names.map((name, s) => `${name} ${format.days(hours[s] ?? 0)}`).join(', ')}; ${format.translate('analytics.total')} ${format.days(total)}, ${items}`,
        tip: [
          ...names.map((name, s) => ({
            tone: STAGE_TONES[s] ?? null,
            label: name,
            value: format.days(hours[s] ?? 0),
          })),
          {
            tone: null,
            label: format.translate('analytics.total'),
            value: `${format.days(total)} · ${items}`,
          },
        ],
      };
    });
  });

  protected readonly formatTick = computed(() => {
    const format = this.format();
    return (days: number, digits: number): string => format.number(days, digits);
  });

  protected readonly leadSub = computed(() => {
    const delivery = this.delivery();
    const format = this.format();
    const days = (hours: number | null | undefined): string => (hours == null ? '—' : format.days(hours));
    return format.translate('analytics.delivery.leadSub', {
      median: days(delivery?.medianHours),
      p85: days(delivery?.p85Hours),
    });
  });

  protected readonly srLead = computed(() => {
    const data = this.data();
    const format = this.format();
    const lead = data.kpis.leadTimeHours;
    const delta = lead === null || data.shortHistory ? null : kpiDeltaOf('lead', lead);
    const sums = STAGES.map((_, s) =>
      (data.delivery?.leadTime ?? []).reduce(
        (sum, bucket) => sum + ([bucket.waitHours, bucket.buildHours, bucket.reviewHours][s] ?? 0),
        0,
      ),
    );
    const slowest = sums.indexOf(Math.max(...sums));
    return format.translate('analytics.delivery.srLead', {
      median: data.delivery?.medianHours == null ? '—' : format.days(data.delivery.medianHours),
      compare:
        delta === null
          ? format.translate('analytics.delta.none')
          : format.delta('lead', delta, data.range).sr,
      stage: this.stageNames()[slowest] ?? '',
    });
  });

  /** Sprints of several projects (the account scope) carry the project's name in their words. */
  private sprintName(project: string, number: number): string {
    const data = this.data();
    const name = this.format().translate('analytics.delivery.sprint', { n: number });
    const projects = new Set((data.delivery?.sprints ?? []).map((sprint) => sprint.project));
    const title = data.projects.find((p) => p.slug === project)?.name ?? project;
    return projects.size > 1 ? `${title} · ${name}` : name;
  }

  protected readonly sprintColumns = computed((): readonly ColumnChartColumn[] => {
    const format = this.format();
    const done = format.translate('analytics.delivery.done');
    const carried = format.translate('analytics.delivery.carried');
    return (this.delivery()?.sprints ?? []).map((sprint) => {
      const name = this.sprintName(sprint.project, sprint.number);
      const current = sprint.isCurrent ? ` · ${format.translate('analytics.delivery.current')}` : '';
      return {
        label: format.translate('analytics.delivery.sprintShort', { n: sprint.number }),
        value: sprint.done,
        outline: sprint.carried,
        valueText: format.number(sprint.done),
        isStrong: sprint.isCurrent,
        aria: `${name}${current}: ${format.number(sprint.done)} ${done}, ${format.number(sprint.carried)} ${carried}`,
        tip: [
          { tone: 'other' as const, label: done, value: format.number(sprint.done) },
          { tone: 'carry' as const, label: carried, value: format.number(sprint.carried) },
        ],
      };
    });
  });

  protected readonly srThroughput = computed(() => {
    const sprints = this.delivery()?.sprints ?? [];
    const last = sprints[sprints.length - 1];
    const previous = sprints[sprints.length - 2];
    if (last === undefined) {
      return '';
    }
    const format = this.format();
    return previous === undefined
      ? format.translate('analytics.delivery.srThroughputOne', { n: last.number, done: last.done })
      : format.translate('analytics.delivery.srThroughput', {
          n: last.number,
          done: last.done,
          previous: previous.done,
        });
  });

  protected readonly leadTable = computed((): readonly AnalyticsTableRow[] => {
    const data = this.data();
    const format = this.format();
    return (data.delivery?.leadTime ?? []).map((bucket, i) => {
      const range = data.buckets[i] ?? { from: data.period.from, to: data.period.to };
      const hours = [bucket.waitHours ?? 0, bucket.buildHours ?? 0, bucket.reviewHours ?? 0];
      return {
        head: format.bucketSpan(range, data.period.bucketDays),
        cells: [
          ...hours.map((value) => format.days(value)),
          format.days(hours.reduce((sum, value) => sum + value, 0)),
          format.number(bucket.items),
        ],
      };
    });
  });

  protected readonly leadColumns = computed(() => {
    const format = this.format();
    return [
      format.translate('analytics.table.bucket'),
      ...this.stageNames(),
      format.translate('analytics.table.total'),
      format.translate('analytics.kpi.merged'),
    ];
  });

  protected readonly sprintTable = computed((): readonly AnalyticsTableRow[] => {
    const format = this.format();
    return (this.delivery()?.sprints ?? []).map((sprint) => ({
      head: `${this.sprintName(sprint.project, sprint.number)}${sprint.isCurrent ? ` · ${format.translate('analytics.delivery.current')}` : ''}`,
      cells: [format.number(sprint.done), format.number(sprint.carried)],
    }));
  });

  protected readonly sprintTableColumns = computed(() => {
    const format = this.format();
    return [
      format.translate('analytics.table.sprint'),
      format.translate('analytics.delivery.done'),
      format.translate('analytics.delivery.carried'),
    ];
  });
}
