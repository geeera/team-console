import { OWNER_ACCOUNT_ID } from '@shared/contracts';
import type { Logger } from '@worker/core';
import { OwnerConnectionsRepo, type ProjectRow } from '@worker/db';
import { wakeAfter } from '@worker/orchestration';
import { commentAuthorIdOf, type Envelope, type JsonObject } from '../github/payload';

/**
 * #1128 (owner decision 2026-12-03): a comment the owner writes on GitHub itself is an answer, as one given in the
 * console is, so it wakes a run that waits for the owner (`releases` lets an answer end `owner` and
 * `item-not-workable` only). The owner is the environment's connected GitHub user, matched by numeric id, never by
 * login or `author_association`; only on a project of the owner account, the account that connection belongs to
 * until T-4 binds connections per user. A comment the console posted itself is an own write and never reaches here.
 * `wakeAfter` never throws, so the delivery is acknowledged whatever the wake does.
 */
export async function wakeOnOwnerComment(
  db: D1Database,
  environment: string,
  project: ProjectRow,
  envelope: Envelope,
  payload: JsonObject,
  now: Date,
  logger: Logger,
): Promise<boolean> {
  if (envelope.action !== 'created' || project.account_id !== OWNER_ACCOUNT_ID) {
    return false;
  }
  const authorId = commentAuthorIdOf(payload);
  if (authorId === null || authorId !== (await new OwnerConnectionsRepo(db).userIdOf(environment))) {
    return false;
  }
  await wakeAfter(db, logger, project.slug, 'answer', now);
  return true;
}
