import {
  isJobState,
  jobModelUsageOf,
  type AccessSource,
  type JobModelUsage,
  type JobState,
  type TokenCounts,
} from '@shared/contracts';
import { JOB_COST_SQL, LINKS_CTE, modelResolver, RAN_SQL } from './analytics.repo';

/** What the jobs of one task, or of every task now in a sprint, reported (#1562); `@worker/analytics` folds the rows. */

export type TaskCostSelector = { readonly item: number } | { readonly sprint: number };

export interface TaskCostJob {
  readonly id: string;
  readonly kind: string;
  readonly role: string;
  readonly state: JobState;
  readonly createdAt: string;
  /** The task it worked on: its own item, or the one its pull request delivers. */
  readonly item: number;
  /** The pull request a check judges or a rework changes; `null` for a first build. */
  readonly pr: number | null;
  /** The commit a check judges. */
  readonly headSha: string | null;
  /** USD through `JOB_COST_SQL`; `null` when the job reported none. */
  readonly cost: number | null;
  readonly usage: readonly JobModelUsage[] | null;
  /** The main loop's own counts, without subagents: what a runner before `modelUsage` reported. */
  readonly mainTokens: TokenCounts;
  readonly runnerId: string | null;
  readonly runnerName: string | null;
  /** Its estimated fraction of the runner's weekly limit; `null` is unknown. */
  readonly limitShare: number | null;
  /** The model of its role's configuration at the claim. */
  readonly configuredModel: string | null;
}

export interface TaskCostFacts {
  /** `projects.access_source`: whose money the figure is. */
  readonly accessSource: AccessSource;
  readonly keyPrefix: string | null;
  readonly jobs: readonly TaskCostJob[];
  /** Titles by item number; a task the tracker does not hold has none. */
  readonly titles: ReadonlyMap<number, string>;
}

const metricSql = (name: string): string =>
  `CASE WHEN json_valid(j.result) THEN json_extract(j.result, '$.metrics.${name}') END`;

interface JobRow {
  id: string;
  kind: string;
  role: string;
  state: string;
  created_at: string;
  team_config_revision: number | null;
  item: number;
  pr: unknown;
  head_sha: unknown;
  cost: unknown;
  usage: string | null;
  input: unknown;
  output: unknown;
  cache_read: unknown;
  cache_write: unknown;
  runner_id: string | null;
  runner_name: string | null;
  limit_share: number | null;
}

interface RevisionRow {
  project_slug: string;
  revision: number;
  config: string;
}

const countOf = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const usdOf = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

// The tasks asked for. A single item needs no tracker row: a GitHub-tracked project's jobs name issue numbers.
const TARGETS = {
  item: `targets AS (SELECT ?2 AS number)`,
  sprint: `targets AS (SELECT i.number FROM items i JOIN sprints s ON s.id = i.sprint_id
             WHERE i.project_slug = ?3 AND s.project_slug = ?3 AND s.number = ?2)`,
} as const;

export class TaskCostRepo {
  constructor(private readonly db: D1Database) {}

  /**
   * Every job that ran for the selected tasks: their `task` and `design-revision` jobs, and the checks of every pull
   * request linked to them (a task may take several). `slug` is the route's, reached through the request's scope.
   */
  async factsOf(slug: string, selector: TaskCostSelector): Promise<TaskCostFacts> {
    const [targets, value] =
      'item' in selector ? [TARGETS.item, selector.item] : [TARGETS.sprint, selector.sprint];
    const slugs = JSON.stringify([slug]);
    const [jobs, titles, project] = await this.db.batch<Record<string, unknown>>([
      this.db
        .prepare(
          `WITH ${LINKS_CTE}, ${targets},
             delivered AS (SELECT item_number, pr_number FROM links WHERE place = 1),
             tied AS (
               SELECT id, CASE WHEN kind = 'review' THEN item_number ELSE json_extract(payload, '$.items[0]') END AS item
                 FROM jobs LEFT JOIN delivered ON kind = 'review' AND pr_number = json_extract(payload, '$.pr')
                WHERE project_slug = ?3 AND kind IN ('task', 'review', 'design-revision') AND ${RAN_SQL})
           SELECT j.id, j.kind, j.role, j.state, j.created_at, j.team_config_revision, t.item,
                  json_extract(j.payload, '$.pr') AS pr, json_extract(j.payload, '$.head_sha') AS head_sha,
                  ${JOB_COST_SQL} AS cost,
                  ${metricSql('modelUsage')} AS usage,
                  ${metricSql('inputTokens')} AS input,
                  ${metricSql('outputTokens')} AS output,
                  ${metricSql('cacheReadInputTokens')} AS cache_read,
                  ${metricSql('cacheCreationInputTokens')} AS cache_write,
                  j.runner_id, r.name AS runner_name, j.limit_share
             FROM tied t JOIN jobs j ON j.id = t.id LEFT JOIN runners r ON r.id = j.runner_id
            WHERE t.item IN (SELECT number FROM targets)
            ORDER BY j.created_at, j.id`,
        )
        .bind(slugs, value, slug),
      this.db
        .prepare(
          `WITH ${targets} SELECT number, title FROM items
            WHERE project_slug = ?3 AND number IN (SELECT number FROM targets)`,
        )
        .bind(slugs, value, slug),
      this.db.prepare(`SELECT access_source, key_prefix FROM projects WHERE slug = ?1`).bind(slug),
    ]);
    const jobRows = (jobs?.results ?? []) as unknown as JobRow[];
    const row = project?.results[0] as { access_source: string; key_prefix: string | null } | undefined;
    const accessSource: AccessSource = row?.access_source === 'api_key' ? 'api_key' : 'subscription';
    const models = modelResolver(await this.revisionsOf(slug, jobRows), { [slug]: accessSource });
    return {
      accessSource,
      keyPrefix: row?.key_prefix ?? null,
      titles: new Map(
        ((titles?.results ?? []) as unknown as { number: number; title: string }[]).map((item) => [
          item.number,
          item.title,
        ]),
      ),
      jobs: jobRows.flatMap((job): TaskCostJob[] =>
        isJobState(job.state)
          ? [
              {
                id: job.id,
                kind: job.kind,
                role: job.role,
                state: job.state,
                createdAt: job.created_at,
                item: job.item,
                pr: countOf(job.pr),
                headSha: typeof job.head_sha === 'string' ? job.head_sha : null,
                cost: usdOf(job.cost),
                usage: usageOf(job.usage),
                mainTokens: {
                  input: countOf(job.input),
                  output: countOf(job.output),
                  cacheRead: countOf(job.cache_read),
                  cacheWrite: countOf(job.cache_write),
                },
                runnerId: job.runner_id,
                runnerName: job.runner_name,
                limitShare: job.limit_share,
                configuredModel: models(slug, job.role, job.team_config_revision),
              },
            ]
          : [],
      ),
    };
  }

  /** Only the revisions these jobs ran under: a project's history of them grows without end. */
  private async revisionsOf(slug: string, jobs: readonly JobRow[]): Promise<RevisionRow[]> {
    const revisions = [...new Set(jobs.flatMap((job) => job.team_config_revision ?? []))];
    if (revisions.length === 0) {
      return [];
    }
    const { results } = await this.db
      .prepare(
        `SELECT project_slug, revision, config FROM team_config_revisions
          WHERE project_slug = ?1 AND revision IN (SELECT value FROM json_each(?2))`,
      )
      .bind(slug, JSON.stringify(revisions))
      .all<RevisionRow>();
    return results;
  }
}

/** `json_extract` answers an array as JSON text, and any scalar a runner may have sent as itself. */
function usageOf(value: unknown): readonly JobModelUsage[] | null {
  if (typeof value !== 'string' || !value.startsWith('[')) {
    return null;
  }
  try {
    return jobModelUsageOf({ modelUsage: JSON.parse(value) as unknown });
  } catch (error: unknown) {
    // A string that only looks like a list: the runner reported no split.
    if (error instanceof SyntaxError) {
      return null;
    }
    throw error;
  }
}
