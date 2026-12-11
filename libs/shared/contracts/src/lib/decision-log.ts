import type { AnswerCommand } from './answer';
import type { OwnerCategory } from './batch-answer';
import type { DecidedQuestion, DecisionChannel } from './owner-decision';

/**
 * The decision log (#1327): every owner decision of every project, in both tracker modes, searchable, append-only and
 * never trimmed. Slice 1 stores and captures; the read API (slice 2), the screen (slice 3), the import (slice 4) and
 * «Заменено» (slice 5) build on these shapes. An entry records history: nothing reads it to authorise anything.
 */

/**
 * How the decision was written down: `tracker` (a console-tracker `owner_decisions` row), `decision` (the console's
 * option-card record), `head-only` (the hub's `/<command> — owner (…): «words»`), `legacy` (an `answerComment`
 * trailer), `plain` (a command typed on GitHub, or the console's plain answer captured as it was written).
 */
export type DecisionLogForm = 'tracker' | 'decision' | 'head-only' | 'legacy' | 'plain';
export const DECISION_LOG_FORMS: readonly DecisionLogForm[] = Object.freeze([
  'tracker',
  'decision',
  'head-only',
  'legacy',
  'plain',
]);

/** Where it came from: the console (`web`, `push`), a comment typed on GitHub (`github`), the one-time import. */
export type DecisionLogVia = 'web' | 'push' | 'github' | 'import';
export const DECISION_LOG_VIA: readonly DecisionLogVia[] = Object.freeze(['web', 'push', 'github', 'import']);

export type DecisionLogChannel = DecisionChannel | 'other';

export const DECISION_LOG_PAGE_MAX = 50;
/** The search query's bounds, in code points and in terms after normalisation. */
export const DECISION_LOG_QUERY_MAX = 200;
export const DECISION_LOG_TERMS_MAX = 12;
/** The stored owner's words and reason, in code points; a longer text is cut and marked `textTruncated`. */
export const DECISION_LOG_TEXT_MAX = 2000;
/** The stored item title, in code points. */
export const DECISION_LOG_TITLE_MAX = 300;

export interface DecisionLogRef {
  readonly id: number;
  readonly decidedAt: string;
}

export interface DecisionLogEntryDto {
  readonly id: number;
  readonly project: { readonly slug: string; readonly displayName: string };
  readonly item: {
    readonly number: number;
    readonly key: string | null;
    readonly title: string;
    readonly url: string | null;
  };
  readonly epic: { readonly number: number } | null;
  readonly kind: OwnerCategory | null;
  readonly categories: readonly OwnerCategory[];
  readonly command: AnswerCommand;
  readonly form: DecisionLogForm;
  readonly ownerSaid: string;
  readonly text: string;
  readonly textTruncated: boolean;
  readonly questions: readonly DecidedQuestion[] | null;
  readonly revision: string | null;
  readonly decidedBy: { readonly kind: 'owner' | 'approver'; readonly login: string };
  readonly decidedAt: string;
  readonly via: DecisionLogVia;
  readonly channel: DecisionLogChannel | null;
  readonly imported: boolean;
  readonly sourceUrl: string | null;
  readonly supersededBy: readonly DecisionLogRef[];
  readonly supersedes: readonly DecisionLogRef[];
}

/** `next` is `${decidedAt}/${id}` of the last entry, or `null` on the last page. */
export interface DecisionLogListDto {
  readonly decisions: readonly DecisionLogEntryDto[];
  readonly next: string | null;
}

export interface SupersedeDecisionInput {
  readonly supersededBy: number;
  readonly reason?: string;
}

export interface DecisionLogLinkDto {
  readonly id: number;
  readonly decisionId: number;
  readonly supersededBy: number;
  readonly reason: string;
  readonly linkedAt: string;
}

export type DecisionImportSkipReason =
  | 'not-owner'
  | 'edited'
  | 'no-command'
  | 'invalid'
  | 'not-own-write'
  | 'pull-request'
  | 'duplicate'
  | 'duplicate-revision';

export interface DecisionImportDto {
  readonly id: number;
  readonly state: 'queued' | 'running' | 'done' | 'failed';
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly finishedAt: string | null;
  readonly stats: {
    readonly pages: number;
    readonly read: number;
    readonly imported: number;
    readonly masked: number;
    readonly skipped: Readonly<Record<DecisionImportSkipReason, number>>;
  };
  readonly error: string | null;
}
