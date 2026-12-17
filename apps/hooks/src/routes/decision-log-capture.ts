import { OWNER_ACCOUNT_ID } from '@shared/contracts';
import { ownerAnswerReadingOf } from '@shared/owner-grammar';
import { errorFieldsOf, type Logger } from '@worker/core';
import { DecisionLogRepo, OwnerConnectionsRepo, type ProjectRow } from '@worker/db';
import { entryOfReading, isStorableReading } from '@worker/decision-log';
import { githubUrlOrNull } from '@worker/read-models';
import {
  commentAuthorIdOf,
  commentBodyEditedAtOf,
  commentOf,
  issueOf,
  type Envelope,
  type JsonObject,
} from '../github/payload';
import { commentedAtOf } from './owner-comment-wake';

/** What became of one comment: an entry, or why not (ids and these words are all that is ever logged). */
export type DecisionCaptureOutcome =
  | 'recorded'
  | 'not-created'
  | 'not-owner-account'
  | 'not-owner'
  | 'pull-request'
  | 'no-answer'
  | 'not-own-write'
  | 'duplicate'
  | 'duplicate-revision'
  | 'failed';

/**
 * #1327: an owner answer typed on GitHub itself (`/approve why`, the hub's `/reject — owner (…): «…»`, a pasted
 * `answerComment`) goes into the decision log when it is written, as one given in the console does. Provenance comes
 * from outside the bytes (#1402): the `created` delivery only (an edit arrives as `edited` and is never read), the
 * author's numeric id equal to the connected owner's (never the login or `author_association`), on a project of the
 * owner account (the #1128 limit until T-4 binds connections per account), and the first owner command line an answer
 * (`ownerAnswerReadingOf`: a quoted, fenced or team-note command is none). The console's own comments were dropped as
 * own writes before this, so a `decision`-form body here is a forgery candidate: refused, logged by ids, never stored.
 * The first decision per revision wins in the table itself. Never throws into the delivery.
 */
export async function captureOwnerDecision(
  db: D1Database,
  environment: string,
  project: ProjectRow,
  envelope: Envelope,
  payload: JsonObject,
  now: Date,
  logger: Logger,
): Promise<DecisionCaptureOutcome> {
  if (envelope.action !== 'created') {
    return 'not-created';
  }
  if (project.account_id !== OWNER_ACCOUNT_ID) {
    return 'not-owner-account';
  }
  const comment = commentOf(payload);
  const issue = issueOf(payload);
  const fields = { slug: project.slug, issue: issue?.number ?? null, commentId: comment?.id ?? null };
  try {
    const authorId = commentAuthorIdOf(payload);
    if (
      comment === null ||
      issue === null ||
      authorId === null ||
      authorId !== (await new OwnerConnectionsRepo(db).userIdOf(environment))
    ) {
      return 'not-owner';
    }
    if (issue.isPullRequest) {
      return 'pull-request';
    }
    const reading = ownerAnswerReadingOf(comment.body);
    if (reading.kind === 'decision') {
      logger.warn('decision log refused', { ...fields, reason: 'not-own-write' });
      return 'not-own-write';
    }
    if (!isStorableReading(reading)) {
      return 'no-answer';
    }
    const entry = entryOfReading(
      reading,
      {
        accountId: project.account_id,
        projectSlug: project.slug,
        comment: {
          id: comment.id,
          url: comment.htmlUrl === null ? null : githubUrlOrNull(comment.htmlUrl),
          createdAt: commentedAtOf(payload, now),
        },
        issue: {
          number: issue.number,
          title: issue.title,
          url: issue.htmlUrl === null ? null : githubUrlOrNull(issue.htmlUrl),
          labels: issue.labels,
        },
        decidedBy: { kind: 'owner', login: comment.author.authorLogin ?? 'owner', userId: String(authorId) },
      },
      'github',
    );
    const outcome = await new DecisionLogRepo(db).append(entry, now.toISOString());
    if (outcome !== 'appended') {
      logger.info('decision log duplicate', { ...fields, outcome });
      return outcome;
    }
    logger.info('decision log recorded', { ...fields, form: entry.form, command: entry.command });
    return 'recorded';
  } catch (error: unknown) {
    logger.error('decision log not recorded', { ...fields, error: errorFieldsOf(error) });
    return 'failed';
  }
}

/** What an `edited` delivery did to the log: a new marker, or why none. */
export type DecisionEditOutcome = 'marked' | 'not-edited' | 'not-logged' | 'failed';

/**
 * #1445 (owner decision): a GitHub comment the log holds was edited after it was recorded. The entry keeps the words
 * as first written (#1402 reads only the `created` delivery); this appends one «изменено после решения» marker per
 * body edit, keyed by GitHub's `updated_at`, so a redelivery marks nothing twice. It names no content and no editor,
 * so any body edit of a logged comment counts, the console's own answer comments included (an own write is dropped
 * after this). Never throws into the delivery.
 */
export async function markEditedDecision(
  db: D1Database,
  project: ProjectRow,
  envelope: Envelope,
  payload: JsonObject,
  now: Date,
  logger: Logger,
): Promise<DecisionEditOutcome> {
  if (envelope.action !== 'edited') {
    return 'not-edited';
  }
  const comment = commentOf(payload);
  const editedAt = commentBodyEditedAtOf(payload);
  if (comment === null || editedAt === null || !Number.isFinite(Date.parse(editedAt))) {
    return 'not-edited';
  }
  const fields = { slug: project.slug, commentId: comment.id };
  try {
    const marked = await new DecisionLogRepo(db).markEdited(
      project.slug,
      comment.id,
      editedAt,
      now.toISOString(),
    );
    if (!marked) {
      return 'not-logged';
    }
    logger.info('decision log edit marked', fields);
    return 'marked';
  } catch (error: unknown) {
    logger.error('decision log edit not marked', { ...fields, error: errorFieldsOf(error) });
    return 'failed';
  }
}
