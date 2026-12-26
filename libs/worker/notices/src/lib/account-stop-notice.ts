import type { AccountStopTrigger } from '@shared/contracts';
import { newUlid } from '@worker/core';
import { accountStopNotification } from '@worker/push';
import { writeNotice, type NoticeDeps, type RunnerScopeNoticeOutcome } from './runner-scope-notice';

export interface AccountStopNoticeInput {
  readonly accountId: string;
  readonly stopId: string;
  readonly trigger: AccountStopTrigger;
  /** ISO 8601 UTC: when the work was stopped or resumed, not when this is written. */
  readonly at: string;
}

/**
 * Tells every owner that all work of the account was stopped or resumed (#1559). One notice per stop and trigger, so a
 * repeated press writes one only if the first could not. Runs after the change committed and never fails it: the audit
 * row is the record.
 */
export async function noticeOwnersOfAccountStop(
  deps: NoticeDeps,
  input: AccountStopNoticeInput,
): Promise<RunnerScopeNoticeOutcome> {
  return writeNotice(deps, {
    notice: {
      id: newUlid(deps.now()),
      accountId: input.accountId,
      kind: 'account.stop',
      dedupeKey: `${input.trigger}:${input.stopId.toLowerCase()}`,
      payload: { trigger: input.trigger },
      at: input.at,
    },
    message: (language) => accountStopNotification(language, input.trigger),
    logFields: { trigger: input.trigger },
    alongside: [],
  });
}
