import { errorFieldsOf, type WorkerContext } from '@worker/core';
import type { ProjectRow } from '@worker/db';
import { parseRepoName } from '@worker/github';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { syncPullRequests } from '../read-models/pull-request-sync';

/**
 * GitHub subrequests the refresh may spend: the token, the repository, the first open page and a few CI reads. What
 * it leaves unread stays stale for the next sync.
 */
export const CHAT_PR_REFRESH_BUDGET = 12;

/**
 * When the owner's message queues the PM's turn, the open pull requests are read into D1 in the background (#1553),
 * so the PM's `GET …/prs` shows the CI of a head pushed since the last sync; a job itself may not ask for `?fresh=1`.
 * The send never waits for it and never fails by it. Only a project the console can read by repository id is
 * refreshed; a recent sync of the same epoch is reused (`syncPullRequests`' own cache).
 */
export function refreshPullRequestsForChat(
  c: WorkerContext<ApiEnv>,
  github: ApiGitHub,
  project: ProjectRow,
): void {
  if (project.repo_id === null || project.installation_id === null) {
    return;
  }
  const repoId = project.repo_id;
  const logger = c.get('logger');
  const refresh = async (): Promise<void> => {
    try {
      const outcome = await syncPullRequests(
        github,
        c.env,
        logger,
        project,
        parseRepoName(project.repo),
        repoId,
        Date.now,
        CHAT_PR_REFRESH_BUDGET,
      );
      logger.info('chat pull requests refreshed', { slug: project.slug, complete: outcome.complete });
    } catch (error: unknown) {
      logger.warn('chat pull requests not refreshed', { slug: project.slug, error: errorFieldsOf(error) });
    }
  };
  c.executionCtx.waitUntil(refresh());
}
