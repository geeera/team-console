import type { AnswerCommand, OwnerDecisionRecord } from '@shared/contracts';
import { errorFieldsOf, type WorkerContext } from '@worker/core';
import { DecisionLogRepo, OwnerConnectionsRepo, type OwnWrite, type ProjectRow } from '@worker/db';
import { entryOfPlainAnswer, entryOfRecord, type GitHubDecisionContext } from '@worker/decision-log';
import { githubUrlOrNull } from '@worker/read-models';
import type { ApiEnv } from '../env';

/** What the console just posted as the owner: its option-card record, or the plain answer of the request. */
export type PostedAnswer =
  | { readonly kind: 'record'; readonly record: OwnerDecisionRecord }
  | {
      readonly kind: 'plain';
      readonly command: AnswerCommand;
      readonly text: string;
      readonly ownerSaid: string;
      readonly via: 'web' | 'push';
      readonly revision: string | null;
    };

export interface PostedIssue {
  readonly number: number;
  readonly title: string;
  readonly url: string | null;
  readonly labels: readonly string[];
}

/**
 * #1327: the decision log's entry for an owner answer the console has just written on GitHub (the answer and the
 * batch route), from what the request already holds: the posted answer, the live issue, the `own_writes` record and
 * GitHub's `created_at` of the comment. Called after the write, never instead of it: nothing here fails the answer.
 * A duplicate (the comment or its revision is in the log already) and any failure are logged with ids only; a missed
 * entry is filled by the import (#1327 S4) re-reading the comment. The service identity's fixture answers are not
 * the owner's decisions and are never logged.
 */
export async function logOwnerAnswer(
  c: WorkerContext<ApiEnv>,
  project: ProjectRow,
  issue: PostedIssue,
  write: OwnWrite,
  createdAt: string | null,
  answer: PostedAnswer,
): Promise<void> {
  const logger = c.get('logger');
  const fields = { slug: project.slug, issue: issue.number, commentId: write.commentId };
  if (c.get('identity').kind === 'service') {
    return;
  }
  try {
    const owner = await new OwnerConnectionsRepo(c.env.DB).find(c.env.ENVIRONMENT);
    const context: GitHubDecisionContext = {
      accountId: project.account_id,
      projectSlug: project.slug,
      comment: {
        id: write.commentId,
        url: githubUrlOrNull(write.url),
        createdAt: createdAt ?? write.createdAt,
      },
      issue,
      decidedBy: {
        kind: 'owner',
        login: owner?.login ?? 'owner',
        userId: owner === null ? null : String(owner.user_id),
      },
    };
    const entry =
      answer.kind === 'record' ? entryOfRecord(answer.record, context) : entryOfPlainAnswer(answer, context);
    const outcome = await new DecisionLogRepo(c.env.DB).append(entry, new Date().toISOString());
    if (outcome !== 'appended') {
      logger.warn('decision log duplicate', { ...fields, outcome });
    }
  } catch (error: unknown) {
    logger.error('decision log not recorded', { ...fields, error: errorFieldsOf(error) });
  }
}
