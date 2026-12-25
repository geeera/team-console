import {
  analyticsRowLinkOf,
  analyticsRunLinkOf,
  type AnalyticsRunLink,
  type AnalyticsSlice,
} from '@console/entities/analytics';
import {
  isTeamRole,
  type AnalyticsDto,
  type AnalyticsJobRowDto,
  type AnalyticsRowDto,
} from '@shared/contracts';
import type { AnalyticsFormat, SpokenValue } from '../analytics-format';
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
  readonly value: SpokenValue;
  readonly meta: string;
  readonly stages: readonly DrillStage[] | null;
  readonly link: readonly string[] | null;
  /** The run view of the run that built the row (#1228): as it opens today, or that older run by `?run=` (#1242). */
  readonly runLink: AnalyticsRunLink | null;
  readonly runLabel: string;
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

function roleOf(role: string, format: AnalyticsFormat): string {
  return isTeamRole(role) ? format.translate(`teamConfig.role.name.${role}`) : role;
}

/** Tenths only where they matter: a wait of seconds, not one of hours. */
function waitOf(job: AnalyticsJobRowDto, format: AnalyticsFormat): string {
  return format.minutes(job.queueMinutes, job.queueMinutes < 10 ? 1 : 0);
}

/** A job's own facts in words: its state, how long it waited for a runner and how long it ran. */
function jobMetaOf(job: AnalyticsJobRowDto, format: AnalyticsFormat): string[] {
  const meta = [
    format.translate(`jobs.state.${job.state}`),
    format.translate('analytics.drill.waited', { time: waitOf(job, format) }),
  ];
  if (job.runMinutes !== null) {
    meta.push(format.translate('analytics.drill.ran', { time: format.minutes(job.runMinutes) }));
  }
  return meta;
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
  const job = row.job;
  const role = job === null ? '' : roleOf(job.role, format);
  const meta: string[] = [];
  // A job is named by what it worked on; its role leads the line, or the title when it worked on nothing named.
  if (job !== null && row.title !== '') {
    meta.push(role);
  }
  // A PR named by its item says which PR; a row keyed `#<pr>` already does.
  if (row.kind !== 'pr' && row.itemNumber !== null && row.prNumber !== null) {
    meta.push(format.translate('analytics.drill.pr', { n: row.prNumber }));
  }
  if (row.itemKind !== null) {
    meta.push(format.translate(`board.kind.${row.itemKind}`));
  }
  if (row.model !== null) {
    meta.push(format.model(row.model));
  }
  if (job !== null) {
    meta.push(...jobMetaOf(job, format));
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
    row.cost !== null || (row.costMissing > 0 && job === null)
      ? format.cost(row.cost, row.costMissing)
      : {
          text:
            hours !== null
              ? format.days(hours.wait + hours.build + hours.review)
              : job !== null
                ? waitOf(job, format)
                : '',
          spoken: null,
        };
  const title = row.title === '' ? role : row.title;
  return {
    id: job === null ? `${row.project}/${row.key}` : `${row.project}/job/${job.id}`,
    key: row.key,
    title,
    value,
    meta: meta.join(' · '),
    stages: stagesOf(row),
    link: analyticsRowLinkOf(row),
    runLink: analyticsRunLinkOf(row),
    runLabel: format.translate('analytics.drill.openRun', { name: row.key === '' ? title : row.key }),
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

/**
 * The filter in words: «Задачи, влитые 24–29 нояб.», «Во что обошлись PR, влитые за 30 дней», «Сделано в спринте 14»
 * (with the project's name on the account scope), «Запуски с итогом «Ошибка» за 7 дней» or «Задания на mac-mini: пн,
 * около 10:00, за 30 дней» (#1242).
 */
export function drillTitleOf(slice: AnalyticsSlice, data: AnalyticsDto, format: AnalyticsFormat): string {
  const sprint = slice.sprint ?? null;
  if (sprint !== null) {
    const title = format.translate('analytics.drill.title.sprint', { n: sprint.number });
    const project = data.projects.find((candidate) => candidate.slug === sprint.project);
    return data.scope.project === null ? `${title} · ${project?.name ?? sprint.project}` : title;
  }
  const bucket = slice.bucket === null ? undefined : data.buckets[slice.bucket];
  const when =
    bucket === undefined
      ? format.translate(`analytics.drill.whenRange.${data.range}`)
      : format.bucketSpan(bucket, data.period.bucketDays);
  const outcome = slice.outcome ?? null;
  if (outcome !== null) {
    const label = format.translate(`analytics.capacity.outcome.${outcome}`);
    return format.translate('analytics.drill.title.outcomes', { outcome: label, when });
  }
  const slot = slice.slot ?? null;
  if (slot !== null) {
    const runner = data.capacity.runners.find((candidate) => candidate.key === slot.runner);
    return format.translate('analytics.drill.title.load', {
      runner: runner === undefined ? slot.runner : format.runner(runner),
      day: format.weekdays()[slot.day] ?? '',
      hour: format.hour(slot.hour),
      when,
    });
  }
  return format.translate(`analytics.drill.title.${slice.metric}`, { when });
}

/**
 * «Показаны 120 из 340…» when a sprint's capped read left its earliest done items out (#1242): its column counts them
 * all. Empty while more pages are left to load, or when nothing was cut.
 */
export function drillNoteOf(
  slice: AnalyticsSlice,
  data: AnalyticsDto,
  format: AnalyticsFormat,
  state: { readonly truncated: boolean; readonly hasMore: boolean; readonly shown: number },
): string {
  const sprint = slice.sprint ?? null;
  if (!state.truncated || state.hasMore || sprint === null) {
    return '';
  }
  const total = data.delivery?.sprints.find(
    (candidate) => candidate.project === sprint.project && candidate.number === sprint.number,
  )?.done;
  return total === undefined
    ? format.translate('analytics.drill.truncatedSome')
    : format.translate('analytics.drill.truncated', {
        n: format.number(state.shown),
        total: format.number(total),
      });
}
