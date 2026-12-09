import type { AnalyticsRowDto } from '@shared/contracts';

/** The analytics page (#783): every project, or one through `?project=`. */
export const ANALYTICS_PATH = '/analytics';

/** Where a project's «Аналитика проекта» goes, for `[routerLink]` and `[queryParams]`. */
export function projectAnalyticsLinkOf(slug: string): {
  readonly path: string;
  readonly queryParams: Readonly<Record<string, string>>;
} {
  return { path: ANALYTICS_PATH, queryParams: { project: slug } };
}

/** Where a row behind a number lives: its item on the console tracker, else its pull request; `null` with neither. */
export function analyticsRowLinkOf(row: AnalyticsRowDto): readonly string[] | null {
  if (row.itemNumber !== null) {
    return ['/p', row.project, 't', String(row.itemNumber)];
  }
  return row.prNumber === null ? null : ['/p', row.project, 'prs', String(row.prNumber)];
}

/** A route with its query, for `[routerLink]` and `[queryParams]`. */
export interface AnalyticsRunLink {
  readonly path: readonly string[];
  readonly queryParams: Readonly<Record<string, string>>;
}

/**
 * The run view of the run that built a row (#1228, #1242): the view as it opens today for the run it shows, else that
 * older run through `?run=`; `null` for a row built outside a run.
 */
export function analyticsRunLinkOf(row: AnalyticsRowDto): AnalyticsRunLink | null {
  const run = row.run;
  if (run === null) {
    return null;
  }
  const path = ['/p', row.project, 'run'];
  return { path, queryParams: run.isLatest ? {} : { run: run.id } };
}
