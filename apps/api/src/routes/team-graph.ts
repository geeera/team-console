import { Hono } from 'hono';
import {
  REVIEW_JOB_ROLES,
  TEAM_GRAPH_DEFAULT_TIMEZONE,
  TEAM_GRAPH_LIVE_ITEMS_MAX,
  TEAM_ROLES,
  isTimezone,
  startOfLocalDayOf,
  type ReviewJobRole,
  type RunnerAvailability,
  type TeamGraphDto,
  type TeamGraphGateDto,
  type TeamGraphMergeDto,
  type TeamGraphRoleDto,
  type TeamGraphVerdict,
  type TeamRole,
} from '@shared/contracts';
import { problem, ulidTimeOf, type Logger, type WorkerHonoEnv } from '@worker/core';
import {
  ItemsRepo,
  JobsRepo,
  RunnersRepo,
  TeamStateRepo,
  VerdictsRepo,
  type GraphPullRequestRecord,
  type VerdictInForceRecord,
  type RoleTallyRecord,
  type TrackerProject,
} from '@worker/db';
import { trackerAccess, trackerProjectOfContext } from '../auth/tracker-access.middleware';
import type { ApiEnv } from '../env';
import { trackerProjectOf } from '../projects/lookup';
import { TrackerReads, readsRows } from '../read-models/tracker-reads';

const P = '/api/v1/projects/:slug';

/**
 * D1 queries of one graph read: the run, the job tally, the pull requests with their verdicts, the runner
 * availability, and on the console tracker the open questions and the approved queue. Never a provider call.
 */
export const TEAM_GRAPH_QUERY_BUDGET = 6;

/** What the graph is assembled from; every part already narrowed to counts, enums and instants. */
export interface TeamGraphInputs {
  readonly now: Date;
  readonly window: TeamGraphDto['window'];
  readonly windowStart: string;
  readonly tally: readonly RoleTallyRecord[];
  readonly pulls: readonly GraphPullRequestRecord[];
  readonly runnerAvailability: RunnerAvailability;
  readonly approved: number | null;
  readonly openQuestions: number | null;
}

const VERDICT_WORD: Readonly<Record<VerdictInForceRecord['verdict'], TeamGraphVerdict>> = {
  approved: 'APPROVED',
  'changes-requested': 'CHANGES REQUESTED',
};

/** The roles whose approval of the current head the gate always needs; SECURITY's need takes the changed files. */
const ALWAYS_REQUIRED: readonly ReviewJobRole[] = ['qa', 'reviewer'];

function rolesOf(tally: readonly RoleTallyRecord[]): Record<TeamRole, TeamGraphRoleDto> {
  const byRole = new Map(tally.map((row) => [row.role, row]));
  return Object.fromEntries(
    TEAM_ROLES.map((role): [TeamRole, TeamGraphRoleDto] => {
      const row = byRole.get(role);
      return [
        role,
        {
          queued: row?.queued ?? 0,
          running: row?.running ?? 0,
          failed: row?.failed ?? 0,
          lost: row?.lost ?? 0,
          items: row?.items.slice(0, TEAM_GRAPH_LIVE_ITEMS_MAX) ?? [],
        },
      ];
    }),
  ) as Record<TeamRole, TeamGraphRoleDto>;
}

function gatesOf(
  roles: Readonly<Record<TeamRole, TeamGraphRoleDto>>,
  pulls: readonly GraphPullRequestRecord[],
): Record<ReviewJobRole, TeamGraphGateDto> {
  const newest = new Map<ReviewJobRole, VerdictInForceRecord>();
  for (const verdict of pulls.flatMap((pull) => pull.verdicts)) {
    const seen = newest.get(verdict.role);
    if (seen === undefined || verdict.createdAt > seen.createdAt) {
      newest.set(verdict.role, verdict);
    }
  }
  return Object.fromEntries(
    REVIEW_JOB_ROLES.map((role): [ReviewJobRole, TeamGraphGateDto] => {
      const last = newest.get(role);
      return [
        role,
        {
          queued: roles[role].queued,
          running: roles[role].running,
          lastVerdict: last === undefined ? null : VERDICT_WORD[last.verdict],
          lastAt: last?.createdAt ?? null,
        },
      ];
    }),
  ) as Record<ReviewJobRole, TeamGraphGateDto>;
}

/** The open pull requests as `TeamGraphMergeDto` says D1 can judge them, plus the merges of the window. */
function mergeOf(pulls: readonly GraphPullRequestRecord[]): TeamGraphMergeDto {
  const merge = { open: 0, passed: 0, waitingVerdicts: 0, blockedCi: 0, merged: 0 };
  for (const pull of pulls) {
    if (pull.state === 'merged') {
      merge.merged += 1;
    }
    if (pull.state !== 'open') {
      continue;
    }
    merge.open += 1;
    if (pull.ciState === 'failure') {
      merge.blockedCi += 1;
      continue;
    }
    const current = pull.verdicts.filter((verdict) => verdict.current);
    const isApproved =
      ALWAYS_REQUIRED.every((role) =>
        current.some((verdict) => verdict.role === role && verdict.verdict === 'approved'),
      ) && current.every((verdict) => verdict.verdict === 'approved');
    if (!isApproved) {
      merge.waitingVerdicts += 1;
    } else if (pull.ciState === 'success') {
      merge.passed += 1;
    }
  }
  return merge;
}

/** The graph from its narrowed inputs: pure, so every state is unit-tested without D1. */
export function teamGraphOf(inputs: TeamGraphInputs): TeamGraphDto {
  const roles = rolesOf(inputs.tally);
  return {
    generatedAt: inputs.now.toISOString(),
    window: inputs.window,
    windowStart: inputs.windowStart,
    roles,
    queue: { approved: inputs.approved },
    gates: gatesOf(roles, inputs.pulls),
    merge: mergeOf(inputs.pulls),
    owner: { openQuestions: inputs.openQuestions },
    runnerAvailability: inputs.runnerAvailability,
  };
}

/** `run` from the run's own start (its id is a ULID minted at Start) while one is on, else local midnight. */
function windowOf(
  runId: string | null,
  timezone: string,
  now: Date,
): Pick<TeamGraphInputs, 'window' | 'windowStart'> {
  const runStart = runId === null ? null : ulidTimeOf(runId);
  return runStart === null
    ? { window: 'today', windowStart: startOfLocalDayOf(timezone, now).toISOString() }
    : { window: 'run', windowStart: new Date(runStart).toISOString() };
}

/**
 * The read itself, at most `TEAM_GRAPH_QUERY_BUDGET` D1 queries, all parameterised and independent once the window is
 * known. A project still on GitHub Issues holds no items in D1, so its queue and questions are `null`, not 0.
 */
export async function teamGraphDtoOf(
  db: D1Database,
  project: TrackerProject,
  timezone: string,
  now: Date,
  logger: Logger,
): Promise<TeamGraphDto> {
  const run = await new TeamStateRepo(db).orchestrationOf(project.slug);
  const window = windowOf(run.runId, timezone, now);
  const onRows = readsRows(project);
  const [tally, pulls, runnerAvailability, questions, approved] = await Promise.all([
    new JobsRepo(db).roleTallyOf(
      project.accountId,
      project.slug,
      window.windowStart,
      TEAM_GRAPH_LIVE_ITEMS_MAX,
    ),
    new VerdictsRepo(db).inForcePerRoleOfProject(project.slug, window.windowStart),
    new RunnersRepo(db).availabilityOf(project.slug, now.toISOString()),
    onRows ? TrackerReads.of(db, project, logger).questions() : Promise.resolve(null),
    onRows ? new ItemsRepo(db).countApprovedOpen(project.slug) : Promise.resolve(null),
  ]);
  return teamGraphOf({
    now,
    ...window,
    tally,
    pulls,
    runnerAvailability,
    approved,
    openQuestions: questions?.items.length ?? null,
  });
}

/**
 * `GET …/team/graph[?tz=<IANA zone>]` (#781 S1, #1153): the team graph's read model, behind the matrix as the
 * account's read (the owner and members get the same body; no job reads it). `tz` only places `today`'s midnight;
 * its shape is checked before `Intl` sees it.
 */
export function createTeamGraphRoutes(): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>().get(
    '/:slug/team/graph',
    trackerAccess(`GET ${P}/team/graph`),
    async (c) => {
      const timezone = c.req.query('tz') ?? TEAM_GRAPH_DEFAULT_TIMEZONE;
      if (!isTimezone(timezone)) {
        return problem(c, {
          type: 'query-invalid',
          title: 'Invalid request',
          status: 400,
          detail: 'tz must be an IANA timezone such as Europe/Kyiv',
        });
      }
      const project = trackerProjectOf(trackerProjectOfContext(c));
      c.header('Cache-Control', 'no-store');
      return c.json(await teamGraphDtoOf(c.env.DB, project, timezone, new Date(), c.get('logger')));
    },
  );
}
