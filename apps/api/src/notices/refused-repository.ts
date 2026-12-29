import type { RunnerRepositoryRefusedTrigger } from '@shared/contracts';
import type { WorkerContext } from '@worker/core';
import { ProjectsRepo } from '@worker/db';
import { noticeOwnersOfRefusedRepository } from '@worker/notices';
import type { ApiEnv } from '../env';
import { noticeDepsOf, type NoticePushOptions } from './notice-deps';

/**
 * #1612: every owner is told that a runner refused the project's repository. The finish has committed and its audit row
 * is the record, so an error here is logged by name and never fails the runner's request.
 */
export async function noticeRefusedRepository(
  c: WorkerContext<ApiEnv>,
  options: NoticePushOptions,
  job: { readonly accountId: string; readonly projectSlug: string },
  trigger: RunnerRepositoryRefusedTrigger,
  at: string,
): Promise<void> {
  try {
    const project = await new ProjectsRepo(c.env.DB).findActiveBySlug(job.projectSlug);
    await noticeOwnersOfRefusedRepository(noticeDepsOf(c, options), {
      accountId: job.accountId,
      projectSlug: job.projectSlug,
      projectName: project?.display_name ?? job.projectSlug,
      trigger,
      at,
    });
  } catch (error: unknown) {
    c.get('logger').error('account notice not written', {
      error: error instanceof Error ? error.name : 'unknown',
      trigger,
    });
  }
}
