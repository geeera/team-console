import { OWNER_ACCOUNT_ID } from '@shared/contracts';
import { errorFieldsOf, type Logger } from '@worker/core';
import { OrchestrationRepo, OwnerConnectionsRepo, type ProjectRow } from '@worker/db';
import { wakeAfter } from '@worker/orchestration';
import { commentAuthorIdOf, type Envelope, type JsonObject } from '../github/payload';

/**
 * #1128 (owner decision 2026-12-03): a comment the owner writes on GitHub itself is an answer, as one given in the
 * console is, so it wakes a run that waits for the owner (`releases` lets an answer end `owner` and
 * `item-not-workable` only). The owner is the environment's connected GitHub user, matched by numeric id, never by
 * login or `author_association`; only on a project of the owner account, the account that connection belongs to
 * until T-4 binds connections per user. A comment the console posted itself is an own write and never reaches here.
 * The comment is recorded first (#1131): one written while a step runs wakes nothing, and the wake that follows that
 * step's finish counts it as an answer. Neither the record nor `wakeAfter` throws, so the delivery is acknowledged
 * whatever they do; a failed record is logged, and the owner's next comment or Continue makes up for it.
 */
export async function wakeOnOwnerComment(
  db: D1Database,
  environment: string,
  project: ProjectRow,
  envelope: Envelope,
  payload: JsonObject,
  now: Date,
  logger: Logger,
): Promise<void> {
  if (envelope.action !== 'created' || project.account_id !== OWNER_ACCOUNT_ID) {
    return;
  }
  const authorId = commentAuthorIdOf(payload);
  if (authorId === null || authorId !== (await new OwnerConnectionsRepo(db).userIdOf(environment))) {
    return;
  }
  try {
    await new OrchestrationRepo(db).recordOwnerComment(project.slug, now.toISOString());
  } catch (error: unknown) {
    logger.error('owner comment not recorded', { slug: project.slug, error: errorFieldsOf(error) });
  }
  await wakeAfter(db, logger, project.slug, 'answer', now);
}
