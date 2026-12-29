import type { RunnerRepositoryRefusedTrigger } from '@shared/contracts';
import { newUlid } from '@worker/core';
import { repositoryRefusedNotification } from '@worker/push';
import { writeNotice, type NoticeDeps, type RunnerScopeNoticeOutcome } from './runner-scope-notice';

export interface RepositoryRefusedNoticeInput {
  readonly accountId: string;
  readonly projectSlug: string;
  /** What the owner calls the project; cleaned by the sender. */
  readonly projectName: string;
  readonly trigger: RunnerRepositoryRefusedTrigger;
  /** ISO 8601 UTC, the finish's time. */
  readonly at: string;
}

/**
 * Tells every owner that a runner refused a project's repository (#1612): either someone changed the project's link on
 * purpose and the computer's admin has to accept it, or it should not have changed. Once a day per project and reason,
 * since every job of the project is refused until then.
 */
export async function noticeOwnersOfRefusedRepository(
  deps: NoticeDeps,
  input: RepositoryRefusedNoticeInput,
): Promise<RunnerScopeNoticeOutcome> {
  return writeNotice(deps, {
    notice: {
      id: newUlid(deps.now()),
      accountId: input.accountId,
      kind: 'runner.repository_refused',
      dedupeKey: `${input.trigger}:${input.projectSlug}:${input.at.slice(0, 10)}`,
      payload: { projectSlug: input.projectSlug, trigger: input.trigger },
      at: input.at,
    },
    message: (language) => repositoryRefusedNotification({ language, projectName: input.projectName }),
    logFields: { trigger: input.trigger, slug: input.projectSlug },
    alongside: [],
  });
}
