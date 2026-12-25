import { env } from 'cloudflare:test';
import { newUlid } from '@worker/core';
import { AccountStopsRepo } from '@worker/db';

// "Stop everything" (#1559) as another request commits it, and its end: a file's cases share the owner's account, so a
// case that stops it resumes it after.

export const stopAccount = (accountId: string) => () =>
  new AccountStopsRepo(env.DB).stop(
    { id: newUlid(), accountId, at: new Date().toISOString(), by: 'spec-owner' },
    { actorKind: 'user' },
  );

export async function resumeAccounts(): Promise<void> {
  await env.DB.prepare(
    `UPDATE account_stops SET resumed_at = ?1, resumed_by = 'spec-owner' WHERE resumed_at IS NULL`,
  )
    .bind(new Date().toISOString())
    .run();
}
