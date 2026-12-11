import {
  ANALYTICS_SPRINT_ITEMS_MAX,
  isItemKind,
  isItemTier,
  isJobState,
  isRunnerRole,
  isUlid,
  jobModelOf,
  resolveTeamConfig,
  type AccessSource,
  type ItemKind,
  type ItemTier,
  type JobState,
  type ResolvedTeamConfigDto,
  type TeamConfig,
} from '@shared/contracts';
import { entitledConcurrencyOf } from '../team-config/claim-admission';

/**
 * The analytics read model's D1 reads (#783 S2, #1162): one batch, every statement parameterised and held to the
 * slugs the route resolved through the request's scope (`scopedProjectsOf` / `findProject`); nothing here widens it.
 * Times are the columns' ISO UTC strings; aggregation is `@worker/analytics`'s, pure.
 */

/** A PR's jobs may start before the window that counts its merge; they are read this far back. */
export const ANALYTICS_JOB_LOOKBACK_DAYS = 30;
/** Statements of one facts read, sent as one D1 batch. */
export const ANALYTICS_QUERY_BUDGET = 9;

export interface AnalyticsJobRecord {
  readonly id: string;
  readonly project: string;
  readonly kind: string;
  readonly role: string;
  readonly state: JobState;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly runnerId: string | null;
  /** USD from the finish's metrics (`total_cost_usd`, else `costUsd`), as `finish` added it to `project_spend`. */
  readonly cost: number | null;
  /** The model the runner picked (`jobModelOf` of the claim's revision); `null` for a role no runner launches. */
  readonly model: string | null;
  /** A `review` job's PR number. */
  readonly prNumber: number | null;
  /** A `task` job's item number. */
  readonly itemNumber: number | null;
  /** The console run it belongs to: its own `payload.run`, else its parent step's; `null` outside a run. */
  readonly runId: string | null;
}

export interface AnalyticsPullRecord {
  readonly project: string;
  readonly number: number;
  readonly title: string;
  readonly openedAt: string | null;
  /** `merged_at` (0059), else the linked item's `done`, else the mirror's last update. */
  readonly mergedAt: string;
  readonly itemNumber: number | null;
  readonly itemKind: ItemKind | null;
  readonly itemTier: ItemTier | null;
  /** The `pr-linked` event's time: the PR's opening when `opened_at` predates 0059. */
  readonly linkedAt: string | null;
}

export interface AnalyticsVerdictRecord {
  readonly project: string;
  readonly prNumber: number;
  readonly role: string;
  readonly verdict: 'approved' | 'changes-requested';
  readonly headSha: string;
  readonly createdAt: string;
}

export interface AnalyticsItemRecord {
  readonly project: string;
  readonly number: number;
  readonly title: string;
  readonly kind: ItemKind;
  readonly tier: ItemTier | null;
  readonly approvedAt: string | null;
  readonly createdAt: string;
  /** The first move to `in-progress`. */
  readonly startedAt: string | null;
  readonly closedAt: string;
  readonly prNumber: number | null;
  readonly linkedAt: string | null;
  /** The number of the sprint it is in, `null` outside one. */
  readonly sprint: number | null;
}

export interface AnalyticsSprintRecord {
  readonly project: string;
  readonly number: number;
  readonly title: string;
  readonly createdAt: string;
  readonly closedAt: string | null;
  readonly doneKinds: readonly ItemKind[];
  readonly carried: number;
}

export interface AnalyticsFacts {
  readonly loadedAt: string;
  readonly jobs: readonly AnalyticsJobRecord[];
  readonly pulls: readonly AnalyticsPullRecord[];
  readonly verdicts: readonly AnalyticsVerdictRecord[];
  readonly items: readonly AnalyticsItemRecord[];
  readonly sprints: readonly AnalyticsSprintRecord[];
  /** Runner id → name, for the runners the window's jobs ran on; the route drops it for a member. */
  readonly runnerNames: Readonly<Record<string, string>>;
  readonly accessSources: Readonly<Record<string, AccessSource>>;
  /** Jobs the scope's accounts may run at once: each account's entitled `maxConcurrency`, summed; `null` with none. */
  readonly concurrencyLimit: number | null;
  /** Project → the run its run view shows: the run on now, else the last one. */
  readonly latestRuns: Readonly<Record<string, string>>;
  /** The scope's first job ever; `null` with none. */
  readonly historyFrom: string | null;
}

export interface AnalyticsWindow {
  /** Projects of the request's scope. */
  readonly slugs: readonly string[];
  /** The previous period's start: the oldest instant a number compares against. */
  readonly from: string;
  /** The end of the current period. */
  readonly to: string;
}

/** The windows of the overview's merged summary (#1299): today lies inside the month, and both end at `to`. */
export interface MergedCountWindow {
  readonly slugs: readonly string[];
  readonly monthFrom: string;
  readonly todayFrom: string;
  readonly to: string;
}

export interface MergedCounts {
  readonly today: number;
  readonly month: number;
  /** As `AnalyticsFacts.historyFrom`: with none, the account has nothing to count yet. */
  readonly historyFrom: string | null;
}

export interface AnalyticsSprintChoice {
  readonly number: number;
  readonly title: string;
  readonly createdAt: string;
  readonly closedAt: string | null;
}

const SCOPED = `SELECT value FROM json_each(?1)`;

export const JOB_COST_SQL = `CASE WHEN NOT json_valid(result) THEN NULL
  WHEN json_type(result, '$.metrics.total_cost_usd') IN ('integer', 'real') THEN json_extract(result, '$.metrics.total_cost_usd')
  WHEN json_type(result, '$.metrics.total_cost_usd') IS NOT NULL THEN NULL
  WHEN json_type(result, '$.metrics.costUsd') IN ('integer', 'real') THEN json_extract(result, '$.metrics.costUsd')
  END`;

// The newest unmarked `pr-linked` event per (project, PR): the item a PR delivers.
const LINKS_CTE = `links AS (
  SELECT i.project_slug, i.number AS item_number, i.kind AS item_kind, i.tier AS item_tier, i.closed_at AS item_closed_at,
         json_extract(e.after, '$.number') AS pr_number, e.at AS linked_at,
         ROW_NUMBER() OVER (PARTITION BY i.project_slug, json_extract(e.after, '$.number') ORDER BY e.id DESC) AS place
    FROM items i JOIN item_events e ON e.item_id = i.id AND e.kind = 'pr-linked' AND e.duplicate_of IS NULL
   WHERE i.project_slug IN (${SCOPED}))`;

const MERGED_AT_SQL = `COALESCE(p.merged_at, l.item_closed_at, p.updated_at)`;

/** The scope's first job ever: an account without one has nothing to count yet. */
const HISTORY_SQL = `SELECT MIN(created_at) AS first FROM jobs WHERE project_slug IN (${SCOPED})`;

/**
 * The sprints the throughput chart shows: the ones the period overlaps, and always each project's four latest. The items
 * read loads their done items too, so a sprint column drills down to exactly what it counts (#1228).
 */
const SHOWN_SPRINTS_CTE = `ranked AS (
    SELECT s.*, ROW_NUMBER() OVER (PARTITION BY s.project_slug ORDER BY s.number DESC) AS recent
      FROM sprints s WHERE s.project_slug IN (${SCOPED}) AND s.created_at < ?3),
  shown AS (SELECT * FROM ranked WHERE recent <= 4 OR closed_at IS NULL OR closed_at >= ?2)`;

/**
 * Each shown sprint's newest done items, at most `?4` (#1242): a sprint of thousands must not load them all. The
 * period's own done items are read whatever this cap says, so no KPI ever shrinks with it.
 */
const SPRINT_ITEMS_CTE = `sprint_items AS (
    SELECT id FROM (
      SELECT i.id, ROW_NUMBER() OVER (PARTITION BY i.sprint_id ORDER BY i.closed_at DESC, i.id DESC) AS place
        FROM items i
       WHERE i.sprint_id IN (SELECT id FROM shown) AND i.status = 'done' AND i.closed_at IS NOT NULL)
     WHERE place <= ?4)`;

interface JobRow {
  id: string;
  project_slug: string;
  kind: string;
  role: string;
  state: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  runner_id: string | null;
  team_config_revision: number | null;
  cost: unknown;
  pr: unknown;
  item: unknown;
  run: unknown;
}

interface PullRow {
  project_slug: string;
  number: number;
  title: string;
  opened_at: string | null;
  merged_at: string;
  item_number: number | null;
  item_kind: string | null;
  item_tier: string | null;
  linked_at: string | null;
}

interface VerdictRow {
  project_slug: string;
  pr_number: number;
  role: string;
  verdict: 'approved' | 'changes-requested';
  head_sha: string;
  created_at: string;
}

interface ItemRow {
  project_slug: string;
  number: number;
  title: string;
  kind: string;
  tier: string | null;
  approved_at: string | null;
  created_at: string;
  started_at: string | null;
  closed_at: string;
  pr_number: unknown;
  linked_at: string | null;
  sprint_number: number | null;
}

interface SprintRow {
  project_slug: string;
  number: number;
  title: string;
  created_at: string;
  closed_at: string | null;
  done_kinds: string;
  carried: number;
}

interface ScopeRow {
  slug: string;
  access_source: AccessSource;
  account_id: string;
  plan: string;
  entitlements: string;
  latest_run: string | null;
}

const positiveInteger = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : null;

const usd = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

function kindsOf(json: string): ItemKind[] {
  const parsed: unknown = JSON.parse(json);
  return Array.isArray(parsed) ? parsed.filter(isItemKind) : [];
}

const isoMinus = (iso: string, days: number): string =>
  new Date(Date.parse(iso) - days * 86_400_000).toISOString();

/** One role's share of a task's or a run's cost (#1326 S2): the route folds roles into families. */
export interface CostRoleRecord {
  readonly role: string;
  /** Dollars over the jobs with a cost. */
  readonly usd: number;
  /** Jobs that ran or run. */
  readonly jobs: number;
  /** Ended jobs with no cost figure. */
  readonly missing: number;
  /** Claimed or running jobs. */
  readonly running: number;
}

export type CostSelector = { readonly item: number } | { readonly run: string };

export interface ProjectCostFacts {
  /** `projects.access_source`: whose money the figure is. */
  readonly accessSource: AccessSource;
  readonly roles: readonly CostRoleRecord[];
}

/** One finished job of a runner with a cost, for its spend (#1326 S2). */
export interface RunnerCostRecord {
  readonly runnerId: string;
  readonly finishedAt: string;
  readonly usd: number;
}

// A job that ran or runs: a queued or never-started one is not a run of the task.
const RAN_SQL = `(started_at IS NOT NULL OR state IN ('claimed', 'running'))`;

// An item's `task` jobs and the `review` jobs of the pull request its newest `pr-linked` event names (analytics' own
// attribution of cost to a task).
const ITEM_JOBS_SQL = `(kind = 'task' AND json_extract(payload, '$.items[0]') = ?2)
  OR (kind = 'review' AND json_extract(payload, '$.pr') = (
    SELECT json_extract(e.after, '$.number') FROM items i
      JOIN item_events e ON e.item_id = i.id AND e.kind = 'pr-linked' AND e.duplicate_of IS NULL
     WHERE i.project_slug = ?1 AND i.number = ?2 ORDER BY e.id DESC LIMIT 1))`;

// A run's jobs: its own `payload.run`, or its parent step's. `json_extract(payload, '$.run')` exactly: the expression
// `jobs_project_payload_run` (0061) indexes.
const RUN_JOBS_SQL = `json_extract(payload, '$.run') = ?2
  OR parent_job_id IN (SELECT id FROM jobs WHERE project_slug = ?1 AND json_extract(payload, '$.run') = ?2)`;

export class AnalyticsRepo {
  constructor(private readonly db: D1Database) {}

  /**
   * What a task or a run cost (#1326 S2), per role, through `JOB_COST_SQL` — the figure analytics and `project_spend`
   * use. `slug` is the route's, reached through the request's scope.
   */
  async costOf(slug: string, selector: CostSelector): Promise<ProjectCostFacts> {
    const isItem = 'item' in selector;
    const [roles, project] = await this.db.batch<Record<string, unknown>>([
      this.db
        .prepare(
          `SELECT role, COALESCE(SUM(cost), 0) AS usd, COUNT(*) AS jobs,
                  SUM(CASE WHEN cost IS NULL AND state NOT IN ('claimed', 'running') THEN 1 ELSE 0 END) AS missing,
                  SUM(CASE WHEN state IN ('claimed', 'running') THEN 1 ELSE 0 END) AS running
             FROM (SELECT role, state, ${JOB_COST_SQL} AS cost FROM jobs
                    WHERE project_slug = ?1 AND ${RAN_SQL} AND (${isItem ? ITEM_JOBS_SQL : RUN_JOBS_SQL}))
            GROUP BY role ORDER BY role`,
        )
        .bind(slug, isItem ? selector.item : selector.run),
      this.db.prepare(`SELECT access_source FROM projects WHERE slug = ?1`).bind(slug),
    ]);
    const rows = (roles?.results ?? []) as unknown as {
      role: string;
      usd: number;
      jobs: number;
      missing: number;
      running: number;
    }[];
    const source = (project?.results[0] as { access_source: string } | undefined)?.access_source;
    return {
      accessSource: source === 'api_key' ? 'api_key' : 'subscription',
      roles: rows.map((row) => ({
        role: row.role,
        usd: usd(row.usd) ?? 0,
        jobs: row.jobs,
        missing: row.missing,
        running: row.running,
      })),
    };
  }

  /**
   * The finished jobs with a cost of the account's `runnerIds` since `from` (#1326 S2: an API-key runner's spend), the
   * same per-job figure. The account is the route's, so another account's runner id reads nothing.
   */
  async runnerCostsOf(
    accountId: string,
    runnerIds: readonly string[],
    from: string,
  ): Promise<RunnerCostRecord[]> {
    if (runnerIds.length === 0) {
      return [];
    }
    const { results } = await this.db
      .prepare(
        `SELECT runner_id, finished_at, cost FROM (
           SELECT runner_id, finished_at, ${JOB_COST_SQL} AS cost FROM jobs
            WHERE account_id = ?1 AND runner_id IN (SELECT value FROM json_each(?2))
              AND finished_at IS NOT NULL AND finished_at >= ?3)
          WHERE cost IS NOT NULL`,
      )
      .bind(accountId, JSON.stringify(runnerIds), from)
      .all<{ runner_id: string; finished_at: string; cost: unknown }>();
    return results.flatMap((row) => {
      const cost = usd(row.cost);
      return cost === null ? [] : [{ runnerId: row.runner_id, finishedAt: row.finished_at, usd: cost }];
    });
  }

  /** The sprint `range=sprint` reads: the open one with the highest number, else the latest; `null` with none. */
  async sprintOf(slug: string): Promise<AnalyticsSprintChoice | null> {
    const row = await this.db
      .prepare(
        `SELECT number, title, created_at, closed_at FROM sprints WHERE project_slug = ?1
         ORDER BY closed_at IS NULL DESC, number DESC LIMIT 1`,
      )
      .bind(slug)
      .first<{ number: number; title: string; created_at: string; closed_at: string | null }>();
    return row === null
      ? null
      : { number: row.number, title: row.title, createdAt: row.created_at, closedAt: row.closed_at };
  }

  /**
   * Merged PRs of the scope today and over the month (#1299), counted with the facts read's own join and merge time,
   * so they are the counts `kpis.merged` makes of those PRs. Two statements, one batch.
   */
  async mergedCountsOf(window: MergedCountWindow): Promise<MergedCounts> {
    const slugs = JSON.stringify(window.slugs);
    const [counts, history] = await this.db.batch<Record<string, unknown>>([
      this.db
        .prepare(
          `WITH ${LINKS_CTE}
           SELECT COUNT(*) AS month, COALESCE(SUM(CASE WHEN m.merged_at >= ?4 THEN 1 ELSE 0 END), 0) AS today
             FROM (SELECT ${MERGED_AT_SQL} AS merged_at
                     FROM pull_requests p
                     LEFT JOIN links l ON l.project_slug = p.project_slug AND l.pr_number = p.number AND l.place = 1
                    WHERE p.project_slug IN (${SCOPED}) AND p.state = 'merged'
                      AND ${MERGED_AT_SQL} >= ?2 AND ${MERGED_AT_SQL} < ?3) m`,
        )
        .bind(slugs, window.monthFrom, window.to, window.todayFrom),
      this.db.prepare(HISTORY_SQL).bind(slugs),
    ]);
    const row = counts?.results[0] as { month: number; today: number } | undefined;
    return {
      today: row?.today ?? 0,
      month: row?.month ?? 0,
      historyFrom: (history?.results[0] as { first: string | null } | undefined)?.first ?? null,
    };
  }

  /** Every fact the model needs for `window`, in one batch of `ANALYTICS_QUERY_BUDGET` statements. */
  async factsOf(window: AnalyticsWindow, loadedAt: string): Promise<AnalyticsFacts> {
    const slugs = JSON.stringify(window.slugs);
    const jobsFrom = isoMinus(window.from, ANALYTICS_JOB_LOOKBACK_DAYS);
    const jobsWindow = `project_slug IN (${SCOPED}) AND created_at >= ?2 AND created_at < ?3`;
    const [jobs, pulls, verdicts, items, sprints, revisions, runners, access, history] = await this.db.batch<
      Record<string, unknown>
    >([
      this.db
        .prepare(
          `SELECT id, project_slug, kind, role, state, created_at, started_at, finished_at, runner_id, team_config_revision,
                  ${JOB_COST_SQL} AS cost,
                  CASE WHEN kind = 'review' THEN json_extract(payload, '$.pr') END AS pr,
                  CASE WHEN kind = 'task' THEN json_extract(payload, '$.items[0]') END AS item,
                  COALESCE(json_extract(payload, '$.run'),
                    (SELECT json_extract(parent.payload, '$.run') FROM jobs parent WHERE parent.id = jobs.parent_job_id)) AS run
             FROM jobs WHERE ${jobsWindow}`,
        )
        .bind(slugs, jobsFrom, window.to),
      this.db
        .prepare(
          `WITH ${LINKS_CTE}
           SELECT p.project_slug, p.number, p.title, p.opened_at, ${MERGED_AT_SQL} AS merged_at,
                  l.item_number, l.item_kind, l.item_tier, l.linked_at
             FROM pull_requests p
             LEFT JOIN links l ON l.project_slug = p.project_slug AND l.pr_number = p.number AND l.place = 1
            WHERE p.project_slug IN (${SCOPED}) AND p.state = 'merged'
              AND ${MERGED_AT_SQL} >= ?2 AND ${MERGED_AT_SQL} < ?3`,
        )
        .bind(slugs, window.from, window.to),
      // Verdicts of merged PRs, from the lookback on: the model keeps those of the PRs it read above.
      this.db
        .prepare(
          `SELECT v.project_slug, v.pr_number, v.role, v.verdict, v.head_sha, v.created_at
             FROM verdicts v JOIN pull_requests p ON p.id = v.pull_request_id AND p.state = 'merged'
            WHERE v.project_slug IN (${SCOPED}) AND v.created_at >= ?2 AND v.created_at < ?3`,
        )
        .bind(slugs, jobsFrom, window.to),
      this.db
        .prepare(
          `WITH ${SHOWN_SPRINTS_CTE}, ${SPRINT_ITEMS_CTE}
           SELECT i.project_slug, i.number, i.title, i.kind, i.tier, i.approved_at, i.created_at, i.closed_at,
                  (SELECT s.number FROM sprints s WHERE s.id = i.sprint_id) AS sprint_number,
                  (SELECT MIN(e.at) FROM item_events e WHERE e.item_id = i.id
                      AND e.kind IN ('status', 'closed', 'reopened')
                      AND json_extract(e.after, '$.status') = 'in-progress') AS started_at,
                  (SELECT json_extract(e.after, '$.number') FROM item_events e WHERE e.item_id = i.id
                      AND e.kind = 'pr-linked' AND e.duplicate_of IS NULL ORDER BY e.id DESC LIMIT 1) AS pr_number,
                  (SELECT MIN(e.at) FROM item_events e WHERE e.item_id = i.id
                      AND e.kind = 'pr-linked' AND e.duplicate_of IS NULL) AS linked_at
             FROM items i
            WHERE i.project_slug IN (${SCOPED}) AND i.status = 'done' AND i.closed_at IS NOT NULL
              AND ((i.closed_at >= ?2 AND i.closed_at < ?3) OR i.id IN (SELECT id FROM sprint_items))`,
        )
        .bind(slugs, window.from, window.to, ANALYTICS_SPRINT_ITEMS_MAX),
      this.db
        .prepare(
          `WITH ${SHOWN_SPRINTS_CTE}
           SELECT r.project_slug, r.number, r.title, r.created_at, r.closed_at,
                  (SELECT json_group_array(i.kind) FROM items i
                    WHERE i.project_slug = r.project_slug AND i.sprint_id = r.id AND i.status = 'done') AS done_kinds,
                  (SELECT COUNT(DISTINCT e.item_id) FROM items i JOIN item_events e ON e.item_id = i.id
                    WHERE i.project_slug = r.project_slug AND e.kind IN ('sprint', 'edited')
                      AND json_extract(e.before, '$.sprint') = r.number
                      AND json_extract(e.after, '$.sprint') > r.number)
                  + CASE WHEN r.closed_at IS NULL THEN 0 ELSE (SELECT COUNT(*) FROM items i
                    WHERE i.project_slug = r.project_slug AND i.sprint_id = r.id AND i.closed_at IS NULL) END AS carried
             FROM shown r
            ORDER BY r.project_slug, r.number`,
        )
        .bind(slugs, window.from, window.to),
      this.db
        .prepare(
          `SELECT project_slug, revision, config FROM team_config_revisions
            WHERE project_slug IN (${SCOPED}) AND revision IN (
              SELECT DISTINCT team_config_revision FROM jobs WHERE ${jobsWindow} AND team_config_revision IS NOT NULL)`,
        )
        .bind(slugs, jobsFrom, window.to),
      // Names only of the scope's accounts' runners that ran a job of the window.
      this.db
        .prepare(
          `SELECT id, name FROM runners
            WHERE account_id IN (SELECT account_id FROM projects WHERE slug IN (${SCOPED}))
              AND id IN (SELECT DISTINCT runner_id FROM jobs WHERE ${jobsWindow} AND runner_id IS NOT NULL)`,
        )
        .bind(slugs, jobsFrom, window.to),
      // The account's plan for the peak's limit, and the run each project's run view shows.
      this.db
        .prepare(
          `SELECT p.slug, p.access_source, p.account_id, a.plan, a.entitlements,
                  COALESCE(t.orchestrate_run_id, t.orchestrate_last_run_id) AS latest_run
             FROM projects p JOIN accounts a ON a.id = p.account_id
             LEFT JOIN team_state t ON t.project_slug = p.slug
            WHERE p.slug IN (${SCOPED})`,
        )
        .bind(slugs),
      this.db.prepare(HISTORY_SQL).bind(slugs),
    ]);
    const scope = (access?.results ?? []) as unknown as ScopeRow[];
    const accessSources = Object.fromEntries(scope.map((row) => [row.slug, row.access_source]));
    const models = modelResolver(
      (revisions?.results ?? []) as unknown as { project_slug: string; revision: number; config: string }[],
      accessSources,
    );
    const firstJob = (history?.results[0] as { first: string | null } | undefined)?.first ?? null;
    return {
      loadedAt,
      jobs: ((jobs?.results ?? []) as unknown as JobRow[]).flatMap((row) =>
        isJobState(row.state) ? [jobOf(row, row.state, models)] : [],
      ),
      pulls: ((pulls?.results ?? []) as unknown as PullRow[]).map(pullOf),
      verdicts: ((verdicts?.results ?? []) as unknown as VerdictRow[]).map((row) => ({
        project: row.project_slug,
        prNumber: row.pr_number,
        role: row.role,
        verdict: row.verdict,
        headSha: row.head_sha,
        createdAt: row.created_at,
      })),
      items: ((items?.results ?? []) as unknown as ItemRow[]).flatMap((row) =>
        isItemKind(row.kind) ? [itemOf(row, row.kind)] : [],
      ),
      sprints: ((sprints?.results ?? []) as unknown as SprintRow[]).map((row) => ({
        project: row.project_slug,
        number: row.number,
        title: row.title,
        createdAt: row.created_at,
        closedAt: row.closed_at,
        doneKinds: kindsOf(row.done_kinds),
        carried: row.carried,
      })),
      runnerNames: Object.fromEntries(
        ((runners?.results ?? []) as unknown as { id: string; name: string }[]).map((row) => [
          row.id,
          row.name,
        ]),
      ),
      accessSources,
      concurrencyLimit: concurrencyLimitOf(scope),
      latestRuns: Object.fromEntries(
        scope.flatMap((row) => (isUlid(row.latest_run) ? [[row.slug, row.latest_run]] : [])),
      ),
      historyFrom: firstJob,
    };
  }
}

/** Each account of the scope once: a scope of two projects of one account holds that account's slots, not twice. */
function concurrencyLimitOf(scope: readonly ScopeRow[]): number | null {
  const accounts = new Map<string, number>();
  for (const row of scope) {
    if (!accounts.has(row.account_id)) {
      accounts.set(row.account_id, entitledConcurrencyOf(row).limit);
    }
  }
  return accounts.size === 0 ? null : [...accounts.values()].reduce((total, limit) => total + limit, 0);
}

type ModelResolver = (project: string, role: string, revision: number | null) => string | null;

/**
 * The model of a past job exactly as the runner picked it (`jobModelOfRecord`'s rule, #783 S1): the view of the
 * claim's revision, or `recommended` with the project's access source without one, through `jobModelOf`. One view
 * per (project, revision), from the batch's own revision rows.
 */
function modelResolver(
  revisions: readonly { project_slug: string; revision: number; config: string }[],
  accessSources: Readonly<Record<string, AccessSource>>,
): ModelResolver {
  const configs = new Map(
    revisions.map((row) => [`${row.project_slug}:${String(row.revision)}`, row.config]),
  );
  const views = new Map<string, ResolvedTeamConfigDto | null>();
  const viewOf = (project: string, revision: number | null): ResolvedTeamConfigDto | null => {
    const key = `${project}:${String(revision)}`;
    if (!views.has(key)) {
      const accessSource = accessSources[project] ?? 'subscription';
      const config = revision === null ? undefined : configs.get(key);
      // A revision the project lacks is a broken invariant (0032's triggers): no model rather than a guess.
      views.set(
        key,
        revision === null
          ? resolveTeamConfig(null, { revision: 0, accessSource })
          : config === undefined
            ? null
            : resolveTeamConfig(JSON.parse(config) as TeamConfig, { revision, accessSource }),
      );
    }
    return views.get(key) ?? null;
  };
  return (project, role, revision) => {
    if (!isRunnerRole(role)) {
      return null;
    }
    const view = viewOf(project, revision);
    return view === null ? null : jobModelOf(role, view);
  };
}

function jobOf(row: JobRow, state: JobState, models: ModelResolver): AnalyticsJobRecord {
  return {
    id: row.id,
    project: row.project_slug,
    kind: row.kind,
    role: row.role,
    state,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    runnerId: row.runner_id,
    cost: usd(row.cost),
    model: models(row.project_slug, row.role, row.team_config_revision),
    prNumber: positiveInteger(row.pr),
    itemNumber: positiveInteger(row.item),
    runId: isUlid(row.run) ? row.run : null,
  };
}

function pullOf(row: PullRow): AnalyticsPullRecord {
  return {
    project: row.project_slug,
    number: row.number,
    title: row.title,
    openedAt: row.opened_at,
    mergedAt: row.merged_at,
    itemNumber: positiveInteger(row.item_number),
    itemKind: isItemKind(row.item_kind) ? row.item_kind : null,
    itemTier: isItemTier(row.item_tier) ? row.item_tier : null,
    linkedAt: row.linked_at,
  };
}

function itemOf(row: ItemRow, kind: ItemKind): AnalyticsItemRecord {
  return {
    project: row.project_slug,
    number: row.number,
    title: row.title,
    kind,
    tier: isItemTier(row.tier) ? row.tier : null,
    approvedAt: row.approved_at,
    createdAt: row.created_at,
    startedAt: row.started_at,
    closedAt: row.closed_at,
    prNumber: positiveInteger(row.pr_number),
    linkedAt: row.linked_at,
    sprint: row.sprint_number,
  };
}
