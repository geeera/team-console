import type { RunnerScopeWidenedTrigger } from '@shared/contracts';
import type { WorkerContext } from '@worker/core';
import { ProjectsRepo } from '@worker/db';
import { noticeOwnersOfWidenedRunner, type RunnerScopeNoticeOutcome } from '@worker/notices';
import type { ApiEnv } from '../env';
import { noticeDepsOf, type NoticePushOptions } from './notice-deps';

export interface WidenedRunnerEvent {
  readonly accountId: string;
  readonly runnerId: string;
  readonly trigger: RunnerScopeWidenedTrigger;
  /**
   * The projects the runner started serving, as the claim's own term judges them after the write. Read inside this
   * helper's guard: the write has committed, so a failing read must not turn the enrolment's answer into a 500.
   */
  readonly newlyServed: () => Promise<readonly string[]>;
  /** The audit row's `at`. */
  readonly at: string;
}

/**
 * #1085 (decision 8a of #793): every owner of the account is told that a runner enrolled with `all`, or re-scoped to
 * it, now serves these existing projects. Runs after the write and its audit row committed: the runner row the served
 * projects are judged from exists only then. Nothing to tell when no project came with it. Never fails the request: the
 * runner is enrolled or re-scoped either way and the audit row is the compliance record, so an error here is logged by
 * name and the request answers as before.
 */
export async function noticeOwnersOfAllScopeRunner(
  c: WorkerContext<ApiEnv>,
  options: NoticePushOptions,
  event: WidenedRunnerEvent,
): Promise<RunnerScopeNoticeOutcome | 'nothing-new'> {
  try {
    const wanted = new Set(await event.newlyServed());
    if (wanted.size === 0) {
      return 'nothing-new';
    }
    const projects = (await new ProjectsRepo(c.env.DB).listActive([event.accountId]))
      .filter((row) => wanted.has(row.slug))
      .map((row) => ({ slug: row.slug, name: row.display_name }));
    if (projects.length === 0) {
      // Archived between the write and this read: the runner serves none of them any more.
      return 'nothing-new';
    }
    return await noticeOwnersOfWidenedRunner(noticeDepsOf(c, options), {
      accountId: event.accountId,
      runnerId: event.runnerId,
      trigger: event.trigger,
      projects,
      at: event.at,
    });
  } catch (error: unknown) {
    c.get('logger').error('account notice not written', {
      error: error instanceof Error ? error.name : 'unknown',
      trigger: event.trigger,
    });
    return 'not-written';
  }
}
