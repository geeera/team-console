import {
  decisionImportSkippedTotal,
  type DecisionImportDto,
  type DecisionImportError,
  type DecisionImportSample,
  type DecisionImportStats,
  type ProjectDto,
} from '@shared/contracts';

/** A project on the import screen: a GitHub one with its latest run, or one whose decisions are in the console. */
export type ImportProjectRow =
  | { readonly kind: 'github'; readonly project: ProjectDto; readonly run: DecisionImportDto | null }
  | { readonly kind: 'console'; readonly project: ProjectDto };

/** What a GitHub project's row says, in the UX spec's words (§8.2). */
export type ImportRowState = 'none' | 'queued' | 'reading' | 'paused' | 'done' | 'stopped';

/** The screen's phase: choose projects, watch the runs, or read the summary. */
export type ImportPhase = 'start' | 'progress' | 'done';

/** Only a GitHub-tracked project has answer comments to read; the console tracker logs its own decisions. */
export function isImportableProject(project: ProjectDto): boolean {
  return project.tracker === undefined || project.tracker === 'github';
}

export function importRowsOf(
  projects: readonly ProjectDto[],
  runs: ReadonlyMap<string, DecisionImportDto | null>,
): ImportProjectRow[] {
  return [...projects]
    .sort((a, b) => a.displayName.localeCompare(b.displayName))
    .map((project) =>
      isImportableProject(project)
        ? { kind: 'github', project, run: runs.get(project.slug) ?? null }
        : { kind: 'console', project },
    );
}

export function rowStateOf(run: DecisionImportDto | null, now: Date): ImportRowState {
  if (run === null) {
    return 'none';
  }
  switch (run.state) {
    case 'queued':
      return 'queued';
    case 'running':
      return run.notBefore !== null && Date.parse(run.notBefore) > now.getTime() ? 'paused' : 'reading';
    case 'done':
      return 'done';
    case 'failed':
      return 'stopped';
  }
}

const isLive = (run: DecisionImportDto | null): boolean =>
  run !== null && (run.state === 'queued' || run.state === 'running');

function runsOf(rows: readonly ImportProjectRow[]): DecisionImportDto[] {
  return rows.flatMap((row) => (row.kind === 'github' && row.run !== null ? [row.run] : []));
}

/** Any run the Cron is still advancing. */
export function hasLiveImport(rows: readonly ImportProjectRow[]): boolean {
  return rows.some((row) => row.kind === 'github' && isLive(row.run));
}

/**
 * Progress while a run is live or stopped (it waits for «Продолжить»); the summary once every run finished; the
 * start while nothing was ever imported.
 */
export function importPhaseOf(rows: readonly ImportProjectRow[]): ImportPhase {
  const runs = runsOf(rows);
  if (runs.some((run) => run.state !== 'done')) {
    return 'progress';
  }
  return runs.length > 0 ? 'done' : 'start';
}

/** Whether the owner still has GitHub history to import: the banner and the empty state's button say so. */
export function isImportPending(rows: readonly ImportProjectRow[]): boolean {
  const github = rows.filter((row) => row.kind === 'github');
  return github.length > 0 && github.every((row) => row.run?.state !== 'done');
}

export interface ImportTotals {
  readonly read: number;
  readonly imported: number;
  readonly skipped: number;
}

export function importTotalsOf(rows: readonly ImportProjectRow[]): ImportTotals {
  return runsOf(rows).reduce(
    (total, run) => ({
      read: total.read + run.stats.read,
      imported: total.imported + run.stats.imported,
      skipped: total.skipped + decisionImportSkippedTotal(run.stats),
    }),
    { read: 0, imported: 0, skipped: 0 },
  );
}

/** The summary's reason rows (§8.3), in its order, each the sum of the server's reasons it stands for. */
export const SKIPPED_GROUPS = [
  { key: 'otherAuthor', reasons: ['not-owner'] },
  { key: 'edited', reasons: ['edited'] },
  { key: 'notAnswer', reasons: ['no-command'] },
  { key: 'unparsed', reasons: ['invalid'] },
  { key: 'notOwnWrite', reasons: ['not-own-write'] },
  { key: 'duplicate', reasons: ['duplicate', 'duplicate-revision'] },
  { key: 'pullRequest', reasons: ['pull-request'] },
  { key: 'issueGone', reasons: ['issue-gone'] },
] as const;

export type SkippedGroupKey = (typeof SKIPPED_GROUPS)[number]['key'];

export interface SkippedGroup {
  readonly key: SkippedGroupKey;
  readonly count: number;
}

/** Skipped counts by the summary's reasons across `runs`; reasons nothing was skipped for are left out. */
export function skippedGroupsOf(runs: readonly DecisionImportStats[]): SkippedGroup[] {
  return SKIPPED_GROUPS.map((group) => ({
    key: group.key,
    count: runs.reduce(
      (total, stats) => total + group.reasons.reduce((sum, reason) => sum + stats.skipped[reason], 0),
      0,
    ),
  })).filter((group) => group.count > 0);
}

export interface SampleLink {
  /** The item as the owner knows it: `TC-1120` under a key prefix, `#640` on GitHub. */
  readonly key: string;
  /** The comment's UTC calendar day, `YYYY-MM-DD`. */
  readonly day: string;
  readonly repo: string;
  readonly href: string;
}

/**
 * A skipped comment the owner may re-answer by hand, as a link to it on GitHub; `null` for an odd repository name
 * (it goes into an `href`).
 */
export function sampleLinkOf(
  repo: string,
  keyPrefix: string | null,
  sample: DecisionImportSample,
): SampleLink | null {
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo)) {
    return null;
  }
  const issue = String(sample.issue);
  return {
    key: keyPrefix === null ? `#${issue}` : `${keyPrefix}-${issue}`,
    day: sample.day,
    repo,
    href: `https://github.com/${repo}/issues/${issue}#issuecomment-${String(sample.commentId)}`,
  };
}

/** Links to every sample of `reason` across the GitHub rows, up to `max`. */
export function sampleLinksOf(
  rows: readonly ImportProjectRow[],
  reason: 'edited' | 'invalid',
  max = 50,
): SampleLink[] {
  return rows
    .flatMap((row) => {
      if (row.kind !== 'github' || row.run === null) {
        return [];
      }
      const { repo, stats } = row.run;
      return stats.samples[reason].map((sample) => sampleLinkOf(repo, row.project.keyPrefix ?? null, sample));
    })
    .filter((link): link is SampleLink => link !== null)
    .slice(0, max);
}

/** The i18n key of a stopped run's reason (§8.2). */
export function stopReasonKeyOf(error: DecisionImportError | null): string {
  switch (error) {
    case 'no-access':
      return 'decisions.import.reason.noAccess';
    case 'owner-not-connected':
      return 'decisions.import.reason.notConnected';
    case 'stopped':
      return 'decisions.import.reason.stopped';
    case 'internal':
      return 'decisions.import.reason.internal';
    case 'github':
    case null:
      return 'decisions.import.reason.github';
  }
}
