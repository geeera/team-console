import { ACCOUNT_NOTICE_RETENTION_DAYS, type AccountStopTrigger } from '@shared/contracts';
import { newUlid } from '@worker/core';
import { accountStopNotification } from '@worker/push';
import { writeNotice, type NoticeDeps, type RunnerScopeNoticeOutcome } from './runner-scope-notice';

const DAY_MS = 86_400_000;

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
 * row is the record. A press repeated after the notices of that time are gone (`expired`) announces nothing.
 */
export async function noticeOwnersOfAccountStop(
  deps: NoticeDeps,
  input: AccountStopNoticeInput,
): Promise<RunnerScopeNoticeOutcome | 'expired'> {
  if (deps.now() - Date.parse(input.at) > ACCOUNT_NOTICE_RETENTION_DAYS * DAY_MS) {
    return 'expired';
  }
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
