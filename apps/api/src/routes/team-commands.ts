import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  DEFAULT_FREEZE_DAYS,
  PAUSE_REASON_MAX_LENGTH,
  TEAM_SLOTS,
  isTeamSlot,
  slotSecretNames,
  type RunLogProblem,
  type RunResponse,
  type SlotLock,
  type SlotStatusDto,
  type TeamCommandResponse,
  type TeamSlot,
  type TeamState,
  type TeamStateDto,
  type TeamStatusDto,
} from '@shared/contracts';
import {
  errorFieldsOf,
  problem,
  type ProblemInit,
  type WorkerContext,
  type WorkerHonoEnv,
} from '@worker/core';
import {
  OwnWritesRepo,
  ownWriteContentHash,
  OwnerRequestsRepo,
  ProjectsRepo,
  SlotRequestsRepo,
  TeamStateRepo,
  isTeamStatePaused,
  snoozeOf,
  type BatchWrap,
  type ExpectedPause,
  type NewAuditEvent,
  type OwnWrite,
  type OwnWriteKind,
  type ProjectRow,
} from '@worker/db';
import { auditActorOf } from '../auth/scope';
import { GitHubError, githubPath, type FetchLike, type RepoName } from '@worker/github';
import { InvalidRoutineConfigError, RoutinesClient, type FireOutcome } from '@worker/routines';
import {
  OVERLAP_WINDOW_MS,
  PAUSED_LABEL,
  RUN_LOG_SLOTS,
  decide,
  effectiveState,
  pauseCommentBody,
  resumeCommentBody,
  timeOf,
  type Run,
} from '@worker/run-log';
import { ownerOnlyMiddleware } from '../auth/owner-only.middleware';
import type { ApiEnv } from '../env';
import type { ApiGitHub, GitHubConnection } from '../github';
import { jsonBody } from '../json-body';
import { isNotWritten, ownerWriter, sha256Hex } from '../owner/owner-writer';
import { connectedOwnerSource, type OwnerConnectionSource } from '../projects/owner-connection';
import {
  canManageProject,
  findProject,
  projectNotFound,
  projectOwnerRefusal,
  repoOf,
  trackerProjectOf,
} from '../projects/lookup';
import { freezeDaysOfFile, ProjectReads, type SprintStatus } from '../read-models/project-reads';
import {
  NO_RUN_LOG,
  RunLogIncompleteError,
  RunLogUnavailableError,
  readRunLog,
  type RunLogView,
} from '../team/run-log-reader';
import { routinesFetch } from '../team/routines';
import { missingSlotsOf, slotTriggerOf } from '../team/slot-secrets';
import { budgetMonthOf, consoleTeamReadOf, consoleTeamStateOf, pausesOf } from '../team/console-team-state';
import { trackerSprintReadOf, trackerSprintStatusOf } from '../team/tracker-sprint';
import { readsRows } from '../read-models/tracker-reads';
import { sprintToday } from '@worker/read-models';
import { wakeAfter } from '@worker/orchestration';
import { accountStopRefusal } from './accounts';

type Context = WorkerContext<ApiEnv>;

/** How a team-state write is asked for, beyond its kind. */
export interface TeamStateWriteOptions {
  /** "Resume this month" (#684), the Needs-you row's alone. */
  readonly waiveBudget?: boolean;
  /** The write's instant; a chat command (#1553 slice 3) proves its effect by it. */
  readonly now?: string;
  /** Statements in the same batch (#1553 slice 3: the owner's chat message and its receipt). */
  readonly wrap?: BatchWrap;
  /** A resume from the chat lifts only this pause, judged in the write itself (#1553 slice 3). */
  readonly expectPause?: ExpectedPause;
}

/** The `paused_by` a pause by this request records: the identity's audit actor. */
export const pausedByOf = (c: Context): string => auditActorOf(c.get('identity')).actor;

/**
 * Pause or resume in `team_state`, with its audit row: the record the claim statement reads, so a paused project hands
 * out no job until resumed; resuming also clears the failure streak. `false` when already in that state.
 * `waiveBudget` (#684) also waives the month's budget when the month has reached it; that alone is a resume that took
 * effect, since the claim refuses an unpaused team at its budget just the same. The console's buttons and the chat's
 * team commands (#1553 slice 3) both write through here.
 */
export async function writeTeamState(
  c: Context,
  project: Pick<ProjectRow, 'slug' | 'account_id'>,
  kind: 'pause' | 'resume',
  options: TeamStateWriteOptions = {},
): Promise<boolean> {
  const repo = new TeamStateRepo(c.env.DB);
  // Read for the audit details only: the write below is conditional on the state, so a racing request decides nothing.
  // The details are context, not the record (#522): whether the row exists, and its kind, actor, target and time,
  // follow the conditional write. A change landing between this read and the write can make the details lag behind:
  // another pause or resume, or the failure-streak pause, each with its own audit row, or a job outcome, which job_events
  // records. Reading them from the write would need the row's old values, and SQLite's RETURNING gives only the new ones.
  const state = await repo.get(project.slug);
  const now = options.now ?? new Date().toISOString();
  const actor = auditActorOf(c.get('identity'));
  const audit: NewAuditEvent = {
    accountId: project.account_id,
    at: now,
    actorKind: actor.kind,
    actor: actor.actor,
    kind: kind === 'pause' ? 'team.paused' : 'team.resumed',
    target: project.slug,
    details: { previousPausedBy: state.pausedBy, failedStreak: state.failedStreak },
    ipCountry: c.req.header('CF-IPCountry') ?? null,
  };
  // #492: conditional on the state, so a concurrent request that got there first makes this one `false`.
  if (kind === 'pause') {
    return repo.pause(project.slug, actor.actor, now, audit, options.wrap);
  }
  if (options.waiveBudget === true) {
    const outcome = await repo.resumeThisMonth(project.slug, now, audit, {
      ...audit,
      kind: 'team.budget-waived',
      details: {},
    });
    return outcome.resumed || outcome.waivedMonth !== null;
  }
  return repo.resume(project.slug, now, audit, options.wrap, options.expectPause);
}

/** What follows a pause or resume that took: the cached team reads, and a resume's wake of a held console run. */
export async function afterTeamStateWrite(
  c: Context,
  project: ProjectRow,
  kind: 'pause' | 'resume',
): Promise<void> {
  await refreshTeamReads(c, project);
  if (kind === 'resume') {
    // #1035: a resume wakes the console run; `wakeAfter` decides whether it goes on.
    await wakeAfter(c.env.DB, c.get('logger'), project.slug, 'resume', new Date());
  }
}

/**
 * Pause and resume on the console's tracker (#467), and the resume of a GitHub-tracker project whose only pause is in
 * `team_state` (#1614). 409 when already in that state.
 */
async function consoleTeamCommand(
  c: Context,
  project: ProjectRow,
  kind: 'pause' | 'resume',
  waiveBudget = false,
): Promise<Response> {
  if (!(await writeTeamState(c, project, kind, { waiveBudget }))) {
    return kind === 'pause'
      ? problem(c, { type: 'team-already-paused', title: 'The team is already paused', status: 409 })
      : problem(c, { type: 'team-not-paused', title: 'The team is not paused', status: 409 });
  }
  await afterTeamStateWrite(c, project, kind);
  const after = await new TeamStateRepo(c.env.DB).get(project.slug);
  const body: TeamStateDto = {
    paused: after.pausedAt !== null,
    pausedAt: after.pausedAt,
    pausedBy: after.pausedBy,
    failedStreak: after.failedStreak,
  };
  c.header('Cache-Control', 'no-store');
  return c.json(body, 201);
}

/** A repeat of the same pause or resume within this window is answered from `own_writes`, not written again. */
export const COMMAND_REPLAY_WINDOW_MS = 60_000;
/** The clone-and-setup gap before `runlog start` writes its entry (architect note on #114 §4). */
export const REQUEST_LOCK_MS = 15 * 60 * 1000;
const PRUNE_AFTER_MS = 24 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 4 * 1024;
// Markers would end the HTML comment the record sits in; control characters have no place in one line of words.
const COMMENT_MARKERS = /<!--|-->/;

function hasControlCharacter(text: string): boolean {
  return [...text].some((char) => {
    const code = char.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });
}

interface GitHubComment {
  readonly id: number;
  readonly html_url: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isComment(value: unknown): value is GitHubComment {
  return isRecord(value) && Number.isSafeInteger(value['id']) && typeof value['html_url'] === 'string';
}

const isAnything = (value: unknown): value is unknown => value !== undefined;

function invalid(c: Context, detail: string): Response {
  return problem(c, { type: 'validation', title: 'Invalid request', status: 422, detail });
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/**
 * The console wrote this pause or resume itself (#169): the overview and the board read the team's run state
 * through the 30 s cache (`ProjectReads.teamRun`), which an own write would otherwise outlive. Bumping the epoch
 * is the same own-write refresh `sprint-commands` uses after moving a sprint date.
 */
async function refreshTeamReads(c: Context, project: ProjectRow): Promise<void> {
  try {
    await new ProjectsRepo(c.env.DB).bumpCacheEpoch(project.slug);
  } catch (error: unknown) {
    c.get('logger').error('team paused or resumed, read cache not refreshed', {
      slug: project.slug,
      error: errorFieldsOf(error),
    });
  }
}

/**
 * `{ waiveBudget: true }` is "Resume this month" from the Needs-you budget row (#684), sent only after the owner
 * confirmed that spending may exceed the budget; any other resume (the commands panel, #733) never waives it.
 */
function parseResume(body: unknown): { waiveBudget: boolean } | string {
  if (body === undefined) {
    return { waiveBudget: false };
  }
  if (!isRecord(body) || Object.keys(body).some((key) => key !== 'waiveBudget')) {
    return 'The body may only carry waiveBudget';
  }
  const waiveBudget = body['waiveBudget'] ?? false;
  return typeof waiveBudget === 'boolean' ? { waiveBudget } : 'waiveBudget must be a boolean';
}

function parsePause(body: unknown): { reason: string } | string {
  if (body === undefined) {
    return { reason: '' };
  }
  if (!isRecord(body) || Object.keys(body).some((key) => key !== 'reason')) {
    return 'The body may only carry reason';
  }
  const reason = body['reason'] ?? '';
  if (typeof reason !== 'string' || reason.length > PAUSE_REASON_MAX_LENGTH) {
    return `reason must be a string of at most ${PAUSE_REASON_MAX_LENGTH} characters`;
  }
  if (COMMENT_MARKERS.test(reason) || hasControlCharacter(reason)) {
    return 'reason must be one line without HTML comment markers';
  }
  return { reason: reason.trim() };
}

function parseRun(body: unknown): { slot: TeamSlot } | string {
  if (!isRecord(body) || Object.keys(body).some((key) => key !== 'slot') || !isTeamSlot(body['slot'])) {
    return 'The body must be {"slot": "pm" | "dev" | "qa"}';
  }
  return { slot: body['slot'] };
}

/** The run of the slot the run log shows in progress (`decide` → overlap), with its window. */
function startedLock(view: RunLogView, slot: TeamSlot, nowMs: number): SlotLock | null {
  const verdict = decide(view.runs, RUN_LOG_SLOTS[slot], nowMs, false);
  if (verdict.decision !== 'overlap' || verdict.runId === undefined) {
    return null;
  }
  const run = view.runs.find((candidate) => candidate.id === verdict.runId);
  const since = run?.at ?? iso(nowMs);
  return { kind: 'started', runId: verdict.runId, since, until: iso(timeOf(since) + OVERLAP_WINDOW_MS) };
}

/**
 * Requests newer than this lock the slot: younger than 15 minutes and not yet followed by a run of the slot in the
 * log. Once the log shows the run, the 3-hour rule takes over.
 */
function requestCutoff(view: RunLogView, slot: TeamSlot, nowMs: number): string {
  const name = RUN_LOG_SLOTS[slot];
  const latestStart = view.runs
    .filter((run) => run.slot === name && run.at !== null)
    .reduce((latest, run) => Math.max(latest, timeOf(run.at)), Number.NEGATIVE_INFINITY);
  return iso(Math.max(nowMs - REQUEST_LOCK_MS, Number.isFinite(latestStart) ? latestStart : 0));
}

function lastRunOf(runs: readonly Run[], slot: TeamSlot, nowMs: number): SlotStatusDto['lastRun'] {
  const name = RUN_LOG_SLOTS[slot];
  for (const run of [...runs].reverse()) {
    const state = effectiveState(run, nowMs);
    if (run.slot === name && state !== 'started') {
      // A state the plugin does not know yet reads as unknown rather than as a success.
      const shown = state === 'finished' ? 'finished' : state === 'failed' ? 'failed' : 'unknown';
      return { at: run.finishedAt ?? run.at ?? '', state: shown };
    }
  }
  return null;
}

function runLogMissing(c: Context, reason: 'none' | RunLogProblem): Response {
  return problem(c, {
    type: 'run-log-missing',
    title: 'The team has no usable run log',
    status: 409,
    detail:
      reason === 'none'
        ? 'The team has not opened its run log yet'
        : reason === 'untrusted'
          ? 'The pinned run log was not opened by the team or the owner'
          : 'Several run logs: pin one as team.run_log_issue in .product-team/project.yml',
    extensions: { reason },
  });
}

/**
 * A run log that could not be read to its newest entry (#143): status, pause, resume and Run now all refuse, since a
 * decision on older entries could fire a second run or misread who paused.
 */
function runLogIncomplete(c: Context, reason: RunLogIncompleteError['reason']): Response {
  return problem(c, {
    type: 'run-log-incomplete',
    title: 'The run log could not be read in full',
    status: 503,
    detail:
      'GitHub did not give the newest run-log entries in one read; nothing was changed or started. Try again.',
    extensions: { reason },
  });
}

/** The run log, or why it cannot be used until it is put right on GitHub; one not read in full answers 503. */
async function runLogRead(
  c: Context,
  installation: GitHubConnection,
  repo: RepoName,
): Promise<{ readonly view: RunLogView } | { readonly unusable: RunLogProblem } | Response> {
  try {
    return { view: await readRunLog(installation, repo) };
  } catch (error: unknown) {
    if (error instanceof RunLogUnavailableError) {
      return { unusable: error.reason };
    }
    if (error instanceof RunLogIncompleteError) {
      c.get('logger').warn('run log not read in full', { reason: error.reason });
      return runLogIncomplete(c, error.reason);
    }
    throw error;
  }
}

export function runPaused(c: Context): Response {
  return problem(c, {
    type: 'run-paused',
    title: 'Development is paused',
    status: 409,
    detail: 'Resume development first',
  });
}

function notConfigured(c: Context, extensions: ProblemInit['extensions']): Response {
  return problem(c, {
    type: 'routine-not-configured',
    title: 'Run now is not set up for this routine',
    status: 409,
    ...(extensions === undefined ? {} : { extensions }),
  });
}

/**
 * The status card's sprint (#218), or `null` when GitHub would not give the milestones: the card says so and the
 * sprint commands stay off, while pause and Run now — which do not need the sprint — keep working.
 */
async function sprintStatusOrNull(
  c: Context,
  reads: ProjectReads,
  trackerSlug: string | null,
  nowMs: number,
): Promise<SprintStatus | null> {
  if (trackerSlug !== null) {
    // #1545: a console-tracker project's sprint is the tracker's, the one its board shows; only the freeze days come
    // from project.yml, and a failed read of it falls back to the default instead of hiding a sprint D1 holds.
    const freezeDays = await trackerFreezeDaysOf(c, reads);
    return trackerSprintStatusOf(
      await trackerSprintReadOf(c.env.DB, trackerSlug, sprintToday(nowMs), freezeDays),
    );
  }
  try {
    return await reads.sprintStatus();
  } catch (error: unknown) {
    if (!(error instanceof GitHubError)) {
      throw error;
    }
    c.get('logger').warn('team status without the sprint', {
      type: error.problem.type,
      githubStatus: error.githubStatus,
    });
    return null;
  }
}

/** `sprint.freeze_days` of project.yml, or `DEFAULT_FREEZE_DAYS` when GitHub does not answer the read. */
async function trackerFreezeDaysOf(c: Context, reads: ProjectReads): Promise<number> {
  try {
    return freezeDaysOfFile(await reads.projectYmlFile());
  } catch (error: unknown) {
    if (!(error instanceof GitHubError)) {
      throw error;
    }
    c.get('logger').warn('tracker sprint with the default freeze days', {
      type: error.problem.type,
      githubStatus: error.githubStatus,
    });
    return DEFAULT_FREEZE_DAYS;
  }
}

export interface TeamCommandsOptions {
  /** The transport of the fire request; the global `fetch` in the Worker, a fake in specs. */
  readonly routinesFetch?: FetchLike;
  /** Milliseconds; the fire deadline (10 s), shorter in specs. */
  readonly routinesDeadlineMs?: number;
  readonly ownerConnection?: OwnerConnectionSource;
}

/**
 * Team commands, part 1 (#114; architect note on the issue): the team's state from the run log, pause / resume
 * written as `runlog pause` / `runlog resume` write them (on the owner's token), and "Run now", which fires the
 * slot's routine through its own trigger token — one attempt, never retried — after the run log and the 15-minute
 * request lock agree that no run of the slot is in progress or on its way. Run now writes nothing to GitHub, so it
 * does not need the owner connection; pause and resume do.
 */
export function createTeamCommandsRoutes(
  github: ApiGitHub,
  options: TeamCommandsOptions = {},
): Hono<WorkerHonoEnv<ApiEnv>> {
  const limit = bodyLimit({ maxSize: MAX_BODY_BYTES });
  const owners = options.ownerConnection ?? connectedOwnerSource(github);
  const baseFetch: FetchLike = options.routinesFetch ?? (async (input, init) => fetch(input, init));

  async function ownerCommand(
    c: Context,
    kind: 'pause' | 'resume',
    reason: string,
    waiveBudget = false,
  ): Promise<Response> {
    const logger = c.get('logger');
    const project = await findProject(c, c.req.param('slug') ?? '');
    if (project === null) {
      return projectNotFound(c);
    }
    const ownerRefusal = projectOwnerRefusal(c, project);
    if (ownerRefusal !== null) {
      return ownerRefusal;
    }
    // #467 (ADR 0006 "Report"): a project on the console's tracker pauses in `team_state`, which the claim honours;
    // the GitHub run log below is the GitHub-tracker path.
    if (project.tracker === 'console') {
      return consoleTeamCommand(c, project, kind, waiveBudget);
    }
    const repo = repoOf(c, project);
    if (repo instanceof Response) {
      return repo;
    }
    const installation = await github.connect(c.env);
    const read = await runLogRead(c, installation, repo);
    if (read instanceof Response) {
      return read;
    }
    // #1614: `team_state` holds this project's jobs too (the failure streak, the budget), so resume lifts it as well as
    // the run log's pause. Alone it needs neither a run log nor the owner's GitHub connection. This also finishes a
    // resume that lifted the run log's pause and then failed here, so it comes before the replay below.
    const hasConsolePause =
      kind === 'resume' &&
      (waiveBudget || isTeamStatePaused(await new TeamStateRepo(c.env.DB).get(project.slug)));
    // #1627: a log that cannot be used does not keep this pause on; nothing is written to GitHub.
    if (hasConsolePause && ('unusable' in read || !read.view.paused)) {
      return consoleTeamCommand(c, project, kind, waiveBudget);
    }
    if ('unusable' in read) {
      return runLogMissing(c, read.unusable);
    }
    const { view } = read;
    if (view.issue === null) {
      return runLogMissing(c, 'none');
    }
    const issue = view.issue;
    const fields = { slug: project.slug, command: kind, identity: c.get('identity').kind };
    const writes = new OwnWritesRepo(c.env.DB);
    const bodyHash = await sha256Hex(`${project.repo}\n${issue.number}\n${kind}\n${reason}`);
    const answer = (write: Pick<OwnWrite, 'url'>, state: TeamState, replayed: boolean): Response => {
      const body: TeamCommandResponse = { state, runLogUrl: issue.htmlUrl, commentUrl: write.url, replayed };
      if (replayed) {
        c.header('Idempotent-Replayed', 'true');
      }
      c.header('Cache-Control', 'no-store');
      return c.json(body, replayed ? 200 : 201);
    };

    // A repeat (a retried tap) is answered as it was, but only while the run log still says what it did.
    const recent = await writes.findRecentByHash(
      project.repo,
      issue.number,
      bodyHash,
      iso(github.now() - COMMAND_REPLAY_WINDOW_MS),
    );
    if (recent !== null && view.paused === (kind === 'pause')) {
      logger.info('team command replayed', fields);
      return answer(recent, view.state, true);
    }
    if (kind === 'pause' && !view.consolePauseHolds) {
      // Fail safe (#141): the plugin does not count the owner's pause in a log the team's bot opened, so the next run
      // after an owner /resume would lift it. Refused until `PLUGIN_COUNTS_OWNER_PAUSE` (@worker/run-log) is lifted;
      // the owner pauses from the team chat instead. Resume stays allowed.
      logger.warn('console pause refused: run log not opened by the owner', fields);
      return problem(c, {
        type: 'pause-unreliable',
        title: 'Pause from the console is not reliable for this project yet',
        status: 409,
        detail:
          'The run log was opened by the team, not by the owner: pause from the team chat (pause skill)',
      });
    }
    if (kind === 'pause' && view.paused) {
      return problem(c, {
        type: 'team-already-paused',
        title: 'The team is already paused',
        status: 409,
        extensions: { state: view.state, pausedAt: view.ownerPause?.pausedAt ?? null },
      });
    }
    if (kind === 'resume' && !view.paused && view.ownerPause === null) {
      return problem(c, { type: 'team-not-paused', title: 'The team is not paused', status: 409 });
    }
    if (!(await writes.claim(bodyHash, github.now(), COMMAND_REPLAY_WINDOW_MS))) {
      return problem(c, {
        type: 'team-command-in-progress',
        title: 'The same command is being written',
        status: 409,
        retryAfter: 2,
      });
    }

    const now = github.now();
    const body =
      kind === 'pause' ? pauseCommentBody({ reason, source: 'team-console' }, now) : resumeCommentBody(now);
    // The replay key is the command, not this body: mark the body too, so the hooks Worker knows the comment as ours
    // if its delivery comes before the record (#1131).
    const contentHash = await ownWriteContentHash(project.repo, issue.number, body);
    const releaseClaims = async (): Promise<void> => {
      await writes.release(bodyHash);
      await writes.release(contentHash);
    };
    let isSent = false;
    let comment: GitHubComment;
    try {
      await writes.markInFlight(contentHash, now, COMMAND_REPLAY_WINDOW_MS);
      const writer = await ownerWriter(c.env, logger, github, installation, {
        repo,
        registered: project.repo,
      });
      // The plugin's order: the label first (what every run checks), then the record.
      if (kind === 'pause') {
        await writer.postJson(
          githubPath`/repos/${repo}/issues/${issue.number}/labels`,
          { labels: [PAUSED_LABEL] },
          isAnything,
        );
      } else if (view.paused) {
        try {
          await writer.delete(githubPath`/repos/${repo}/issues/${issue.number}/labels/${PAUSED_LABEL}`);
        } catch (error: unknown) {
          // Removed meanwhile: resume still records itself, as `runlog resume` does.
          if (!(error instanceof GitHubError && error.problem.type === 'github-not-found')) {
            throw error;
          }
        }
      }
      // Only the comment is held off for the replay window when GitHub may have written it; a label write is repeated
      // safely, so a failure before this point releases the claims.
      isSent = true;
      comment = await writer.postJson(
        githubPath`/repos/${repo}/issues/${issue.number}/comments`,
        { body },
        isComment,
      );
    } catch (error: unknown) {
      if (!isSent || isNotWritten(error)) {
        await releaseClaims();
      } else {
        logger.warn('team command may have been written; a repeat is held for the replay window', fields);
      }
      throw error;
    }

    const write: OwnWrite = {
      commentId: comment.id,
      repo: project.repo,
      issueNumber: issue.number,
      kind: kind satisfies OwnWriteKind,
      bodyHash,
      url: comment.html_url,
      createdAt: iso(github.now()),
    };
    try {
      await writes.record(write);
      await releaseClaims();
    } catch (error: unknown) {
      logger.error('team command written but not recorded', { ...fields, error: errorFieldsOf(error) });
    }
    if (hasConsolePause) {
      // After the run log's: a GitHub refusal above leaves both pauses on, never a half-resumed team.
      await writeTeamState(c, project, 'resume', { waiveBudget });
    }
    await refreshTeamReads(c, project);
    if (kind === 'resume') {
      await wakeAfter(c.env.DB, logger, project.slug, 'resume', new Date());
    }
    logger.info('team command written', fields);
    return answer(write, kind === 'pause' ? 'paused-by-owner' : 'running', false);
  }

  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .get('/:slug/team/status', async (c) => {
      const project = await findProject(c, c.req.param('slug'));
      if (project === null) {
        return projectNotFound(c);
      }
      const repo = repoOf(c, project);
      if (repo instanceof Response) {
        return repo;
      }
      const nowMs = github.now();
      const read = await runLogRead(c, await github.connect(c.env), repo);
      if (read instanceof Response) {
        return read;
      }
      // #738: a console-tracker team pauses in `team_state`, and a pause there always holds (the claim reads it).
      // #1545: with what the team is doing and whether a runner could take its work, as the board says them.
      const consoleRead =
        project.tracker === 'console'
          ? await consoleTeamReadOf(c.env.DB, project.slug, new Date(nowMs))
          : null;
      const isTracker = consoleRead !== null;
      // #1614: `team_state` holds the jobs of a GitHub-tracker project too; there the run log can hold a pause beside it.
      const consoleState = consoleRead?.state ?? (await consoleTeamStateOf(c.env.DB, project.slug));
      // #1627: an unusable log may hold a pause nobody can read, so alone it is never answered as a running team.
      if ('unusable' in read && (isTracker || consoleState.state === 'running')) {
        return runLogMissing(c, read.unusable);
      }
      const view: RunLogView = 'unusable' in read ? { ...NO_RUN_LOG, consolePauseHolds: false } : read.view;
      const requests = new SlotRequestsRepo(c.env.DB);
      const slots: SlotStatusDto[] = [];
      for (const slot of TEAM_SLOTS) {
        let lock = startedLock(view, slot, nowMs);
        if (lock === null) {
          const request = await requests.findLocking(project.slug, slot, requestCutoff(view, slot, nowMs));
          if (request !== null) {
            const until = iso(timeOf(request.requestedAt) + REQUEST_LOCK_MS);
            lock = {
              kind: request.state === 'unknown' ? 'unknown' : 'requested',
              since: request.requestedAt,
              until,
            };
          }
        }
        slots.push({
          slot,
          setup: slotTriggerOf(c.env, project.slug, slot) === null ? 'missing' : 'present',
          secrets: slotSecretNames(project.slug, slot),
          lastRun: lastRunOf(view.runs, slot, nowMs),
          lock,
        });
      }
      const sprint = await sprintStatusOrNull(
        c,
        new ProjectReads(github, c.env, project, repo, github.now),
        readsRows(trackerProjectOf(project)) ? project.slug : null,
        nowMs,
      );
      const runLogState = {
        state: view.state,
        pausedAt: view.state === 'paused-by-owner' ? (view.ownerPause?.pausedAt ?? null) : null,
      };
      const pauses = [
        ...pausesOf('console', consoleState),
        ...(isTracker ? [] : pausesOf('run-log', runLogState)),
      ];
      const body: TeamStatusDto = {
        state: pauses[0]?.state ?? 'running',
        pausedAt: pauses[0]?.pausedAt ?? null,
        pauses,
        runLogUrl: view.issue?.htmlUrl ?? null,
        ...('unusable' in read ? { runLogProblem: read.unusable } : {}),
        ownerConnected: (await owners.current(c.env, c.get('logger'))) !== null,
        environment: c.env.ENVIRONMENT,
        slots,
        snooze: snoozeOf(project, nowMs),
        checkedAt: iso(nowMs),
        sprint: sprint?.sprint ?? null,
        progress: sprint?.progress ?? null,
        calendar: sprint?.calendar ?? null,
        pendingRequests: await new OwnerRequestsRepo(c.env.DB).countPending(project.slug),
        pauseHolds: isTracker || view.consolePauseHolds,
        pauseLiftsAtNextRun: !isTracker && view.liftedAtNextRun,
        budget: isTracker
          ? await budgetMonthOf(c.env.DB, project.slug, iso(nowMs), canManageProject(c, project))
          : null,
        ...(consoleRead === null ? {} : { consoleTeam: consoleRead.consoleTeam }),
      };
      c.header('Cache-Control', 'no-store');
      return c.json(body);
    })

    .post('/:slug/team/pause', ownerOnlyMiddleware, limit, async (c) => {
      const request = parsePause(await jsonBody(c));
      return typeof request === 'string' ? invalid(c, request) : ownerCommand(c, 'pause', request.reason);
    })

    .post('/:slug/team/resume', ownerOnlyMiddleware, limit, async (c) => {
      const request = parseResume(await jsonBody(c));
      return typeof request === 'string'
        ? invalid(c, request)
        : ownerCommand(c, 'resume', '', request.waiveBudget);
    })

    .post('/:slug/runs', ownerOnlyMiddleware, limit, async (c) => {
      const logger = c.get('logger');
      const project = await findProject(c, c.req.param('slug'));
      if (project === null) {
        return projectNotFound(c);
      }
      const ownerRefusal = projectOwnerRefusal(c, project);
      if (ownerRefusal !== null) {
        return ownerRefusal;
      }
      const repo = repoOf(c, project);
      if (repo instanceof Response) {
        return repo;
      }
      const request = parseRun(await jsonBody(c));
      if (typeof request === 'string') {
        return invalid(c, request);
      }
      const { slot } = request;
      // #731, #1614: nothing starts while `team_state` holds a pause (owner, failure streak, budget), on either tracker.
      if ((await consoleTeamStateOf(c.env.DB, project.slug)).state !== 'running') {
        return runPaused(c);
      }
      // #1559: a routine runs outside the console, so a stop can hold it only here, before it is fired.
      const stopped = await accountStopRefusal(c, project.account_id);
      if (stopped !== null) {
        return stopped;
      }
      const trigger = slotTriggerOf(c.env, project.slug, slot);
      if (trigger === null) {
        return notConfigured(c, { missing: missingSlotsOf(c.env, project.slug) });
      }

      // 1–2: the run log, read fresh: paused, or a run of the slot inside the overlap window.
      const nowMs = github.now();
      const read = await runLogRead(c, await github.connect(c.env), repo);
      if (read instanceof Response) {
        return read;
      }
      if ('unusable' in read) {
        return runLogMissing(c, read.unusable);
      }
      const { view } = read;
      if (view.paused) {
        return runPaused(c);
      }
      const started = startedLock(view, slot, nowMs);
      if (started?.kind === 'started') {
        return problem(c, {
          type: 'run-in-progress',
          title: 'A run of this slot is in progress',
          status: 409,
          extensions: { runId: started.runId, since: started.since, until: started.until },
        });
      }

      // 3: the request lock, claimed in one statement so two taps never fire twice.
      const requests = new SlotRequestsRepo(c.env.DB);
      const requestedAt = iso(nowMs);
      const cutoff = requestCutoff(view, slot, nowMs);
      const claimed = await requests.claim(project.slug, slot, requestedAt, cutoff);
      if (claimed === null) {
        const locking = await requests.findLocking(project.slug, slot, cutoff);
        const since = locking?.requestedAt ?? requestedAt;
        return problem(c, {
          type: 'run-requested',
          title: 'This run was requested already',
          status: 409,
          extensions: {
            since,
            until: iso(timeOf(since) + REQUEST_LOCK_MS),
            lock: locking?.state === 'unknown' ? 'unknown' : 'requested',
          },
        });
      }
      await requests.prune(iso(nowMs - PRUNE_AFTER_MS));

      const fields = { slug: project.slug, slot, identity: c.get('identity').kind };
      const client = new RoutinesClient(
        routinesFetch(c.env, baseFetch),
        options.routinesDeadlineMs === undefined ? {} : { deadlineMs: options.routinesDeadlineMs },
      );
      let outcome: FireOutcome;
      try {
        outcome = await client.fire({
          routineId: trigger.routineId,
          token: trigger.token,
          text: `product=${project.slug} repo=${project.repo} slot=${RUN_LOG_SLOTS[slot]} source=team-console requested_at=${requestedAt}`,
        });
      } catch (error: unknown) {
        await requests.release(claimed);
        if (error instanceof InvalidRoutineConfigError) {
          logger.warn('routine secret malformed', { ...fields, part: error.part });
          return notConfigured(c, { step: error.part });
        }
        throw error;
      }
      logger.info('routine fire answered', { ...fields, outcome: outcome.kind });

      const until = iso(nowMs + REQUEST_LOCK_MS);
      switch (outcome.kind) {
        case 'fired': {
          await requests.settle(claimed, 'fired', outcome.sessionId);
          const body: RunResponse = {
            slot,
            requestedAt,
            lockedUntil: until,
            runLogUrl: view.issue?.htmlUrl ?? null,
          };
          c.header('Cache-Control', 'no-store');
          return c.json(body, 202);
        }
        case 'unknown':
          await requests.settle(claimed, 'unknown', null);
          return problem(c, {
            type: 'routine-unknown',
            title: 'The run service did not answer',
            status: 504,
            detail: 'It is unknown whether the run started',
            extensions: { until },
          });
        default:
          break;
      }
      // Every other answer is a refusal before any session: nothing started, the slot is free again.
      await requests.release(claimed);
      switch (outcome.kind) {
        case 'rate-limited':
          return problem(c, {
            type: 'routine-rate-limited',
            title: 'Run limit reached',
            status: 429,
            detail: 'At most 30 per hour for this routine, or 100 per hour for the account',
            retryAfter: outcome.retryAfter,
          });
        case 'paused':
          return problem(c, {
            type: 'routine-paused',
            title: 'The routine is switched off in Claude Code',
            status: 409,
            detail: 'Switch it on at claude.ai/code/routines',
          });
        case 'unauthorized':
          return notConfigured(c, { step: 'token' });
        case 'not-found':
          return notConfigured(c, { step: 'routine' });
        case 'unavailable':
          return problem(c, {
            type: 'routine-unavailable',
            title: 'The run service is unavailable',
            status: 502,
            detail: `The run service answered ${outcome.status}`,
          });
      }
    });
}
