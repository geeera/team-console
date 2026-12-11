import { itemKeyOf } from '@shared/contracts';
import { errorFieldsOf, type Logger } from '@worker/core';
import { DecisionLogRepo, type UnloggedTrackerDecision } from '@worker/db';
import { entryOfTrackerDecision, type DecisionLogEntry } from '@worker/decision-log';
import { trackerCategoriesOf } from '@worker/read-models';
import type { ApiEnv } from '../env';

/** Tracker decisions one tick copies into the log: a bounded batch; the rest wait for the next tick. */
export const DECISION_LOG_BACKFILL_MAX = 50;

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
 * #1327 slice 1: the decision log's Cron work. Copies console-tracker decisions written before 0068 (dev test data:
 * no project has cut over) through the one writer, `DecisionLogRepo.appendStatements`, since a stem needs JS and SQL
 * cannot backfill it. Each decision is appended on its own, so one that fails (logged by id) never holds the others
 * back; one that got its entry meanwhile is a duplicate and writes nothing. Deletes nothing: the log has no retention
 * (#1332). The import ticks and the GitHub epic backfill join this sweep in slice 4.
 */
export async function sweepDecisionLog(env: ApiEnv, now: Date, logger: Logger): Promise<void> {
  const repo = new DecisionLogRepo(env.DB);
  const unlogged = await repo.unloggedTrackerDecisions(DECISION_LOG_BACKFILL_MAX);
  if (unlogged.length === 0) {
    return;
  }
  const recordedAt = now.toISOString();
  let appended = 0;
  for (const decision of unlogged) {
    try {
      if ((await repo.append(entryOf(decision), recordedAt)) === 'appended') {
        appended += 1;
      }
    } catch (error: unknown) {
      logger.error('decision log backfill failed', { decisionId: decision.id, error: errorFieldsOf(error) });
    }
  }
  logger.info('decision log backfilled', { decisions: unlogged.length, appended });
}
