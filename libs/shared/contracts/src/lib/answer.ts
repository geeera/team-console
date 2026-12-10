import type { OwnerCategory } from './batch-answer';
import type { DecisionBinding } from './owner-decision';
import type { ProblemDetails } from './problem-details';

/**
 * The owner's inbox sections an answer can be given in (the plugin's `inbox.classify`): a question, a design
 * waiting for approval, the demo's release decision, an owner action item, a task that needs the owner's machine.
 */
export type Section = 'question' | 'design' | 'release' | 'owner' | 'local';

/** What the owner can answer with (the plugin's `brief.ANSWERABLE`); `done` is only for action items. */
export type AnswerCommand = 'approve' | 'reject' | 'go' | 'no-go' | 'override' | 'done';

/** Upper bound of `text` and `ownerSaid`, in UTF-16 code units. */
export const ANSWER_TEXT_MAX_LENGTH = 2000;

/** `POST /api/v1/projects/:slug/issues/:number/answer`. */
export interface AnswerRequest {
  readonly command: AnswerCommand;
  /** The reason or note after the command; required for `reject`, `no-go` and `override`. */
  readonly text?: string;
  /** The owner's own words, quoted in the comment so the answer can be traced to them. */
  readonly ownerSaid: string;
  /**
   * #1323: an answer on an option card binds to the revision of the questions the owner saw; an approve carries every
   * question's choice and is written as `decisionComment`. Absent on any other answer.
   */
  readonly decision?: DecisionBinding;
  /** How the owner answered: on the card (`web`, the default) or from a notification's action (`push`). */
  readonly via?: 'web' | 'push';
}

/** 201 for a new comment; 200 with `Idempotent-Replayed: true` and `replayed: true` for a repeat within 60 s. */
export interface AnswerResponse {
  readonly commentId: number;
  readonly url: string;
  readonly section: Section;
  readonly command: AnswerCommand;
  readonly replayed: boolean;
}

/**
 * A repeat of the same answer within this window is answered from the console's own writes instead of being posted
 * again (ADR 0001 decision 19). The console re-reads the item before repeating an answer it first sent longer ago (#120).
 */
export const ANSWER_REPLAY_WINDOW_MS = 60_000;

/** The furthest back `POST …/answer/lookup` looks for a comment the console already wrote (#120). */
export const ANSWER_LOOKUP_MAX_MS = 6 * 60 * 60 * 1000;

/**
 * `POST /api/v1/projects/:slug/issues/:number/answer/lookup` (#120): the item re-read before an answer is repeated
 * past the replay window. The same fields as the `AnswerRequest` being repeated, plus how long ago (milliseconds,
 * measured on the device) it was first sent. Nothing is written.
 */
export interface AnswerLookupRequest extends AnswerRequest {
  readonly sentAgoMs: number;
}

/**
 * 200: `answer` is the comment the console already wrote with exactly this answer since it was first sent
 * (`replayed: true`), even when the issue was closed or relabelled since (#266), or `null` when none is on the issue
 * and the answer may be posted. When nothing was written and the issue no longer takes the answer, the answer
 * route's problems (`issue-closed`, `answer-*`). On an option card (#1323) the write bound to the revision is this
 * answer only when the request composes again to its very bytes with the write's own date; another answer to that
 * revision is 409 `already-answered` with that write's own `url` and `decidedAt`, never `answer`.
 */
export interface AnswerLookupResponse {
  readonly answer: AnswerResponse | null;
}

/**
 * Why the grammar refused an answer; the problem type is `answer-<code>`. `too-long`: a decision record past
 * `DECISION_COMMENT_MAX_LENGTH` (it is never truncated).
 */
export type AnswerRefusalCode = 'not-waiting' | 'not-allowed' | 'needs-words' | 'needs-reason' | 'too-long';

/** The longest decision comment, in UTF-16 units; GitHub takes 65 536. */
export const DECISION_COMMENT_MAX_LENGTH = 60_000;

/** 422 `answer-<code>`: the issue's section as the server derived it and the commands it accepts. */
export interface AnswerProblem extends ProblemDetails {
  readonly section: Section | null;
  readonly allowed: readonly AnswerCommand[];
}

/**
 * 409 `question-changed` (#1323): the item's questions are not the ones the owner answered. `revision` is the live
 * one, `null` when the item holds no option card any more; the client re-reads the item.
 */
export interface QuestionChangedProblem extends ProblemDetails {
  readonly revision: string | null;
}

/**
 * 409 `already-answered` (#1323): this revision of the questions was answered already. GitHub mode names the comment
 * (`url`), the console tracker the decision (`decisionId`); `decidedAt` is when.
 */
export interface AlreadyAnsweredProblem extends ProblemDetails {
  readonly url?: string;
  readonly decisionId?: number;
  readonly decidedAt: string;
}

/** 422 `answer-choices-invalid`: a choice names no live question or option, or a question is missing. */
export interface AnswerChoicesInvalidProblem extends ProblemDetails {
  readonly field: string;
}

/** 422 `answer-confirmation-required`: the item's sensitive categories need `decision.confirmed: true`. */
export interface AnswerConfirmationRequiredProblem extends ProblemDetails {
  readonly categories: readonly OwnerCategory[];
}
