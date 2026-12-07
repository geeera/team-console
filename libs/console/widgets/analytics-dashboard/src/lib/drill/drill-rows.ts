import { analyticsRowLinkOf, type AnalyticsSlice } from '@console/entities/analytics';
import type { AnalyticsDto, AnalyticsRowDto } from '@shared/contracts';
import type { AnalyticsFormat } from '../analytics-format';
import type { ChartTone } from '../charts/chart-tip';

export interface DrillStage {
  readonly tone: ChartTone;
  /** Of the row's whole lead time, 0–1. */
  readonly share: number;
}

/** One row of the drill-down as it is drawn: what it is, what it cost or took, and where it opens. */
export interface DrillRow {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  /** Money for the owner, else the lead time of an item; empty when neither is known. */
  readonly value: string;
  readonly meta: string;
  readonly stages: readonly DrillStage[] | null;
  readonly link: readonly string[] | null;
}

const STAGE_TONES: readonly ChartTone[] = ['plan', 'build', 'check'];

function stagesOf(row: AnalyticsRowDto): readonly DrillStage[] | null {
  const hours = row.stageHours;
  if (hours === null) {
    return null;
  }
  const values = [hours.wait, hours.build, hours.review];
  const total = values.reduce((sum, value) => sum + Math.max(0, value), 0);
  if (total <= 0) {
    return null;
  }
  return values.map((value, i) => ({ tone: STAGE_TONES[i] ?? 'other', share: Math.max(0, value) / total }));
}

/**
 * A row behind a number in words (#783 S4): «PR #374 · Функция · Sonnet 5 · раундов: 2 · Team Console». The
 * project is named only on the account scope; money appears only when the Worker sent it (the owner's rows).
 */
export function drillRowOf(
  row: AnalyticsRowDto,
  format: AnalyticsFormat,
  projectName: string | null,
): DrillRow {
  const meta: string[] = [];
  if (row.kind === 'item' && row.prNumber !== null) {
    meta.push(format.translate('analytics.drill.pr', { n: row.prNumber }));
  }
  if (row.itemKind !== null) {
    meta.push(format.translate(`board.kind.${row.itemKind}`));
  }
  if (row.model !== null) {
    meta.push(format.model(row.model));
  }
  if (row.rounds === 0) {
    meta.push(format.translate('analytics.drill.firstTime'));
  } else if (row.rounds !== null) {
    meta.push(format.plural('analytics.drill.rounds', row.rounds));
  }
  if (projectName !== null) {
    meta.push(projectName);
  }
  const hours = row.stageHours;
  const value =
    row.cost !== null
      ? format.usdCents(row.cost)
      : hours !== null
        ? format.days(hours.wait + hours.build + hours.review)
        : '';
  return {
    id: `${row.project}/${row.key}`,
    key: row.key,
    title: row.title,
    value,
    meta: meta.join(' · '),
    stages: stagesOf(row),
    link: analyticsRowLinkOf(row),
  };
}

/** The drill-down's rows; the project is named on each row only when the scope spans several. */
export function drillRowsOf(
  rows: readonly AnalyticsRowDto[],
  data: AnalyticsDto,
  format: AnalyticsFormat,
): readonly DrillRow[] {
  const isAccount = data.scope.project === null;
  const names = new Map(data.projects.map((project) => [project.slug, project.name]));
  return rows.map((row) =>
    drillRowOf(row, format, isAccount ? (names.get(row.project) ?? row.project) : null),
  );
}

/** The filter in words: «Задачи, влитые 24–29 нояб.» or «Во что обошлись PR, влитые за 30 дней». */
export function drillTitleOf(slice: AnalyticsSlice, data: AnalyticsDto, format: AnalyticsFormat): string {
  const bucket = slice.bucket === null ? undefined : data.buckets[slice.bucket];
  const when =
    bucket === undefined
      ? format.translate(`analytics.drill.whenRange.${data.range}`)
      : format.bucketSpan(bucket, data.period.bucketDays);
  return format.translate(`analytics.drill.title.${slice.metric}`, { when });
}
