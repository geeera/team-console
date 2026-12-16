import { itemKeyOf } from '@shared/contracts';
import { errorFieldsOf, type Logger } from '@worker/core';
import {
  DecisionImportsRepo,
  DecisionLogRepo,
  ProjectsRepo,
  type UncheckedEpic,
  type UnloggedTrackerDecision,
} from '@worker/db';
import { entryOfTrackerDecision, type DecisionLogEntry } from '@worker/decision-log';
import { GitHubClient, GitHubError, githubPath, parseRepoName } from '@worker/github';
import { trackerCategoriesOf } from '@worker/read-models';
import type { ApiEnv } from '../env';
import type { ApiGitHub, GitHubConnection } from '../github';
import { SubrequestBudget } from './budget';
import { IMPORT_TOKEN_SUBREQUESTS, advanceImport } from './import';

/** Tracker decisions one tick copies into the log: a bounded batch; the rest wait for the next tick. */
export const DECISION_LOG_BACKFILL_MAX = 50;
/**
 * Pages of `DECISION_LOG_BACKFILL_MAX` unlogged decisions one tick reads at most: a page of rows that keep failing
 * no longer holds back the rows behind it (#1445), and the reads stay bounded.
 */
export const DECISION_LOG_BACKFILL_PAGES = 4;
/** GitHub subrequests one Cron invocation spends on the log: under the free plan's 50, which the other sweeps share. */
export const DECISION_LOG_SUBREQUESTS = 40;
/** Epic lookups per tick at most, from what the imports leave of the budget. */
export const DECISION_LOG_EPIC_READS = 20;
/** Live import runs one tick looks at; one project's run rarely leaves budget for the next. */
const IMPORT_RUNS_PER_TICK = 10;

function entryOf(decision: UnloggedTrackerDecision): DecisionLogEntry {
  return entryOfTrackerDecision(decision, {
    accountId: decision.accountId,
    projectSlug: decision.projectSlug,
    ownerDecision: { id: decision.id },
    item: {
      number: decision.itemNumber,
      key: decision.keyPrefix === null ? null : itemKeyOf(decision.keyPrefix, decision.itemNumber),
      title: decision.itemTitle,
    },
    epicNumber: decision.parentNumber,
    categories: trackerCategoriesOf(decision.askCategory, decision.labels),
    // A row written before 0068 names no user; the owner is all the tracker lets decide.
    decidedBy: { kind: 'owner', login: 'owner', userId: null },
  });
}

/**
 * Console-tracker decisions written before 0068, copied through the one writer (a stem needs JS, SQL cannot): up to
 * `DECISION_LOG_BACKFILL_MAX` appended per tick, read a page at a time past the rows that failed, so one that keeps
 * failing (logged by id each tick) never starves the rows behind it.
 */
async function backfillTrackerDecisions(env: ApiEnv, now: Date, logger: Logger): Promise<void> {
  const repo = new DecisionLogRepo(env.DB);
  const recordedAt = now.toISOString();
  let read = 0;
  let appended = 0;
  let failed = 0;
  let afterId = 0;
  for (let page = 0; page < DECISION_LOG_BACKFILL_PAGES && appended < DECISION_LOG_BACKFILL_MAX; page += 1) {
    const wanted = DECISION_LOG_BACKFILL_MAX - appended;
    const unlogged = await repo.unloggedTrackerDecisions(wanted, afterId);
    let failedHere = 0;
    for (const decision of unlogged) {
      afterId = decision.id;
      try {
        if ((await repo.append(entryOf(decision), recordedAt)) === 'appended') {
          appended += 1;
        }
      } catch (error: unknown) {
        failedHere += 1;
        logger.error('decision log backfill failed', {
          decisionId: decision.id,
          error: errorFieldsOf(error),
        });
      }
    }
    read += unlogged.length;
    failed += failedHere;
    // Read on only past a full page that had failures: the rows behind them would otherwise wait forever.
    if (unlogged.length < wanted || failedHere === 0) {
      break;
    }
  }
  if (read > 0) {
    logger.info('decision log backfilled', { decisions: read, appended, failed });
  }
}

/** Advances the live import runs, the least recently advanced first, until the budget is spent. */
async function advanceImports(
  env: ApiEnv,
  now: Date,
  logger: Logger,
  connect: () => Promise<GitHubConnection>,
  budget: SubrequestBudget,
): Promise<void> {
  const runs = new DecisionImportsRepo(env.DB);
  const projects = new ProjectsRepo(env.DB);
  for (const run of await runs.due(IMPORT_RUNS_PER_TICK)) {
    if (budget.remaining <= IMPORT_TOKEN_SUBREQUESTS) {
      return;
    }
    try {
      const project = await projects.findActiveBySlug(run.projectSlug);
      if (project === null) {
        // Archived since it started: nothing left to read it for.
        await runs.save(run.id, { ...run, error: 'no-access', state: 'failed', now: now.toISOString() });
        continue;
      }
      await advanceImport(
        { db: env.DB, environment: env.ENVIRONMENT, github: await connect(), now, logger },
        run,
        project,
        budget,
      );
    } catch (error: unknown) {
      logger.error('decision import tick failed', {
        slug: run.projectSlug,
        importId: run.id,
        error: errorFieldsOf(error),
      });
    }
  }
}

/**
 * Refusals no later tick will change: the entry is checked with no epic rather than retried forever. `github-auth`
 * here is a 401/403 on a read the repository's freshly minted token made, so the app cannot read that repository's
 * issues; the cost is an epic left empty if the app is fixed later (it only feeds a filter).
 */
const PERMANENT_EPIC_FAILURES: ReadonlySet<string> = new Set([
  'github-app-not-installed',
  'github-auth',
  'github-permission-not-accepted',
]);

/**
 * Each GitHub entry's epic, once: its issue's parent through the sub-issues API (`GET …/issues/{n}/parent`, the
 * structured link «До цели» uses, never a body mention); a 404 is "no epic". One entry's failure never holds back
 * the entries behind it (#1327 S4 QA): a repository the app can no longer read gets its entries checked with no epic
 * (the one-time set 0068 allows), any other failure skips that entry until a later tick, and only a rate limit or a
 * lost connection ends the pass.
 */
async function backfillEpics(
  env: ApiEnv,
  now: Date,
  logger: Logger,
  connect: () => Promise<GitHubConnection>,
  budget: SubrequestBudget,
): Promise<void> {
  const reads = Math.min(DECISION_LOG_EPIC_READS, budget.remaining - IMPORT_TOKEN_SUBREQUESTS);
  if (reads <= 0) {
    return;
  }
  const repo = new DecisionLogRepo(env.DB);
  const unchecked = await repo.uncheckedEpics(reads);
  const clients = new Map<string, GitHubClient>();
  const checkedAt = now.toISOString();
  for (const entry of unchecked) {
    let client: GitHubClient | null;
    try {
      client = await clientFor(entry, clients, connect, budget);
    } catch (error: unknown) {
      logger.warn('decision log epics not read', { error: errorFieldsOf(error) });
      return;
    }
    if (client === null || !budget.spend()) {
      return;
    }
    try {
      await repo.setEpic(entry.id, await parentOf(client, entry), checkedAt);
    } catch (error: unknown) {
      const type = error instanceof GitHubError ? error.problem.type : null;
      logger.warn('decision log epic not read', { decisionId: entry.id, error: errorFieldsOf(error) });
      if (type === 'github-rate-limit') {
        return;
      }
      if (type !== null && PERMANENT_EPIC_FAILURES.has(type)) {
        await repo.setEpic(entry.id, null, checkedAt);
      }
    }
  }
}

async function clientFor(
  entry: UncheckedEpic,
  clients: Map<string, GitHubClient>,
  connect: () => Promise<GitHubConnection>,
  budget: SubrequestBudget,
): Promise<GitHubClient | null> {
  const cached = clients.get(entry.repo);
  if (cached !== undefined) {
    return cached;
  }
  if (!budget.spend(IMPORT_TOKEN_SUBREQUESTS)) {
    return null;
  }
  const connection = await connect();
  const client = new GitHubClient(
    connection.fetch,
    connection.auth.tokenSourceFor(parseRepoName(entry.repo)),
  );
  clients.set(entry.repo, client);
  return client;
}

const isParent = (value: unknown): value is { number: number } =>
  typeof value === 'object' && value !== null && Number.isSafeInteger((value as { number?: unknown }).number);

async function parentOf(client: GitHubClient, entry: UncheckedEpic): Promise<number | null> {
  try {
    const repo = parseRepoName(entry.repo);
    return (await client.getJson(githubPath`/repos/${repo}/issues/${entry.itemNumber}/parent`, isParent))
      .number;
  } catch (error: unknown) {
    if (error instanceof GitHubError && error.problem.type === 'github-not-found') {
      return null;
    }
    throw error;
  }
}

/**
 * #1327: the decision log's Cron work, each part on its own so one failing does not hold the others. Copies
 * console-tracker decisions written before 0068; advances the one-time GitHub imports (S4) under a fixed subrequest
 * budget, resumable from each run's cursor; then looks up GitHub entries' epics with what is left. Deletes nothing:
 * the log has no retention (#1332).
 */
export async function sweepDecisionLog(
  env: ApiEnv,
  now: Date,
  logger: Logger,
  github: Pick<ApiGitHub, 'connect'>,
): Promise<void> {
  try {
    await backfillTrackerDecisions(env, now, logger);
  } catch (error: unknown) {
    logger.error('decision log backfill failed', { error: errorFieldsOf(error) });
  }
  const budget = new SubrequestBudget(DECISION_LOG_SUBREQUESTS);
  let connection: Promise<GitHubConnection> | undefined;
  const connect = (): Promise<GitHubConnection> => (connection ??= github.connect(env));
  await advanceImports(env, now, logger, connect, budget);
  try {
    await backfillEpics(env, now, logger, connect, budget);
  } catch (error: unknown) {
    logger.error('decision log epic backfill failed', { error: errorFieldsOf(error) });
  }
}
