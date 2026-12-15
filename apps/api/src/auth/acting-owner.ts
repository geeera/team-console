import type { WorkerContext } from '@worker/core';
import type { ApiEnv } from '../env';

/**
 * The `users` row an owner's act is recorded under (`imports.requested_by`, `decision_log_links.linked_by`): the
 * signed-in user, else — the Access door and the local bypass have no user — the account's first owner. `null` when
 * the account has none on record. The caller has already judged that the identity owns `accountId`.
 */
export async function actingOwnerUserIdOf(
  c: WorkerContext<ApiEnv>,
  accountId: string,
): Promise<string | null> {
  const identity = c.get('identity');
  if (identity.kind === 'user' && identity.userId !== null) {
    return identity.userId;
  }
  const row = await c.env.DB.prepare(
    `SELECT user_id FROM account_members WHERE account_id = ?1 AND role = 'owner' ORDER BY joined_at, user_id LIMIT 1`,
  )
    .bind(accountId)
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
}
