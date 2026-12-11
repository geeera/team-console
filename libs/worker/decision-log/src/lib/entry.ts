import {
  DECIDED_OPTION_TEXT_MAX,
  DECIDED_QUESTION_TEXT_MAX,
  DECISION_LOG_TEXT_MAX,
  DECISION_LOG_TITLE_MAX,
  type AnswerCommand,
  type DecidedQuestion,
  type DecisionLogChannel,
  type DecisionLogForm,
  type OwnerCategory,
  type OwnerDecisionRecord,
} from '@shared/contracts';
import { categoriesOf, type OwnerAnswerReading } from '@shared/owner-grammar';
import { kindOf } from './kind';
import { storedTextOf } from './plain';
import { normaliseSearchText } from './search/search-text';

/** Who decided: provenance is `userId` (a GitHub id or `users.id`, as text); `login` is for display only. */
export interface DecisionLogDecider {
  readonly kind: 'owner' | 'approver';
  readonly login: string;
  readonly userId: string | null;
}

/**
 * Where an entry comes from. A tracker entry names its `owner_decisions` row, or — inside the batch that inserts it —
 * the newest decision of the item; a GitHub entry names its comment.
 */
export type DecisionLogOrigin =
  | {
      readonly source: 'tracker';
      readonly ownerDecision: { readonly id: number } | { readonly newestOfItem: number };
    }
  | { readonly source: 'github'; readonly commentId: number; readonly commentUrl: string | null };

/**
 * One decision as the log stores it: every text already plain, masked and bounded (`storedTextOf`), so the repository
 * writes it as it is. Built only by the functions below; `DecisionLogRepo.appendStatements` derives the search text.
 */
export interface DecisionLogEntry {
  readonly accountId: string;
  readonly projectSlug: string;
  readonly origin: DecisionLogOrigin;
  readonly item: {
    readonly number: number;
    readonly key: string | null;
    readonly title: string;
    readonly url: string | null;
  };
  /** The parent at decision time when it was free to know; `null` leaves it to the backfill. */
  readonly epicNumber: number | null;
  readonly form: DecisionLogForm;
  readonly command: AnswerCommand;
  readonly ownerSaid: string;
  readonly text: string;
  readonly textTruncated: boolean;
  readonly questions: readonly DecidedQuestion[] | null;
  readonly revision: string | null;
  readonly categories: readonly OwnerCategory[];
  readonly kind: OwnerCategory | null;
  readonly decidedBy: DecisionLogDecider;
  readonly decidedAt: string;
  readonly via: 'web' | 'push' | 'github' | 'import';
  readonly channel: DecisionLogChannel | null;
  /** How many texts had a secret shape masked (the import counts them). */
  readonly maskedTexts: number;
}

/** The GitHub facts every GitHub-mode writer has in hand. */
export interface GitHubDecisionContext {
  readonly accountId: string;
  readonly projectSlug: string;
  readonly comment: { readonly id: number; readonly url: string | null; readonly createdAt: string };
  readonly issue: {
    readonly number: number;
    readonly title: string;
    readonly url: string | null;
    readonly labels: readonly string[];
  };
  readonly decidedBy: DecisionLogDecider;
}

/** The texts of an entry, stored; `maskedTexts` counts the masked ones. */
class TextStore {
  maskedTexts = 0;
  truncated = false;

  /** `counts`: a cut marks the entry `textTruncated` (the words and the reason only). */
  text(raw: string, max: number, counts = true, markdown = false): string {
    const stored = storedTextOf(raw, max, markdown);
    if (stored.masked) {
      this.maskedTexts += 1;
    }
    if (counts && stored.truncated) {
      this.truncated = true;
    }
    return stored.text;
  }

  questions(questions: readonly DecidedQuestion[] | null): DecidedQuestion[] | null {
    return (
      questions?.map((question) => ({
        ...question,
        text: this.oneLine(question.text, DECIDED_QUESTION_TEXT_MAX),
        options: question.options.map((option) => ({
          letter: option.letter,
          text: this.oneLine(option.text, DECIDED_OPTION_TEXT_MAX),
        })),
      })) ?? null
    );
  }

  /** A card text: already one bounded line; masked, and never empty (0067's shape trigger). */
  private oneLine(raw: string, max: number): string {
    const stored = this.text(raw, max, false).replace(/\s+/gu, ' ').trim();
    return stored === '' ? '…' : stored;
  }
}

function githubBase(
  context: GitHubDecisionContext,
  store: TextStore,
): Pick<
  DecisionLogEntry,
  | 'accountId'
  | 'projectSlug'
  | 'origin'
  | 'item'
  | 'epicNumber'
  | 'categories'
  | 'kind'
  | 'decidedBy'
  | 'decidedAt'
> {
  const categories = categoriesOf(context.issue.labels);
  return {
    accountId: context.accountId,
    projectSlug: context.projectSlug,
    origin: { source: 'github', commentId: context.comment.id, commentUrl: context.comment.url },
    item: {
      number: context.issue.number,
      key: null,
      title: store.text(context.issue.title, DECISION_LOG_TITLE_MAX, false),
      url: context.issue.url,
    },
    epicNumber: null,
    categories,
    kind: kindOf(categories),
    decidedBy: context.decidedBy,
    decidedAt: context.comment.createdAt,
  };
}

/** The console's own option-card record, as it posted it (form `decision`). */
export function entryOfRecord(record: OwnerDecisionRecord, context: GitHubDecisionContext): DecisionLogEntry {
  const store = new TextStore();
  const base = githubBase(context, store);
  const ownerSaid = store.text(record.ownerSaid, DECISION_LOG_TEXT_MAX);
  const questions = store.questions(record.questions);
  return {
    ...base,
    form: 'decision',
    command: record.command,
    ownerSaid,
    text: '',
    textTruncated: store.truncated,
    questions,
    revision: record.revision,
    via: record.via,
    channel: 'team console',
    maskedTexts: store.maskedTexts,
  };
}

/** The console's own plain answer, as it posted it (form `plain`: the request's command, reason and words). */
export function entryOfPlainAnswer(
  answer: {
    readonly command: AnswerCommand;
    readonly text: string;
    readonly ownerSaid: string;
    readonly via: 'web' | 'push';
    readonly revision: string | null;
  },
  context: GitHubDecisionContext,
): DecisionLogEntry {
  const store = new TextStore();
  const base = githubBase(context, store);
  const ownerSaid = store.text(answer.ownerSaid, DECISION_LOG_TEXT_MAX);
  const text = store.text(answer.text, DECISION_LOG_TEXT_MAX);
  return {
    ...base,
    form: 'plain',
    command: answer.command,
    ownerSaid,
    text,
    textTruncated: store.truncated,
    questions: null,
    revision: answer.revision,
    via: answer.via,
    channel: 'team console',
    maskedTexts: store.maskedTexts,
  };
}

/** A reading the log stores; `none` and `invalid` never are. */
export type StorableReading = Exclude<
  OwnerAnswerReading,
  { readonly kind: 'none' } | { readonly kind: 'invalid' }
>;

export function isStorableReading(reading: OwnerAnswerReading): reading is StorableReading {
  return reading.kind !== 'none' && reading.kind !== 'invalid';
}

/**
 * A comment read off GitHub (the webhook, `via: github`; the import, `via: import`). Provenance is the caller's,
 * judged before: the owner's numeric id, an unedited comment, a `decision` form only from the console's own writes.
 * `decidedAt` is the comment's creation, never a head line's date.
 */
export function entryOfReading(
  reading: StorableReading,
  context: GitHubDecisionContext,
  via: 'github' | 'import',
): DecisionLogEntry {
  const store = new TextStore();
  const base = githubBase(context, store);
  const common = { ...base, via, questions: null, revision: null } as const;
  switch (reading.kind) {
    case 'decision': {
      const ownerSaid = store.text(reading.ownerSaid, DECISION_LOG_TEXT_MAX);
      const text = store.text(reading.note, DECISION_LOG_TEXT_MAX);
      const questions = store.questions(reading.questions);
      return {
        ...common,
        form: 'decision',
        command: 'approve',
        ownerSaid,
        text,
        textTruncated: store.truncated,
        questions,
        revision: reading.revision,
        channel: reading.channel,
        maskedTexts: store.maskedTexts,
      };
    }
    case 'head-only': {
      const ownerSaid = store.text(reading.ownerSaid, DECISION_LOG_TEXT_MAX);
      const text = store.text(reading.note, DECISION_LOG_TEXT_MAX, true, true);
      return {
        ...common,
        form: 'head-only',
        command: reading.command,
        ownerSaid,
        text,
        textTruncated: store.truncated,
        channel: reading.channel,
        maskedTexts: store.maskedTexts,
      };
    }
    case 'legacy': {
      const ownerSaid = store.text(reading.ownerSaid, DECISION_LOG_TEXT_MAX);
      const text = store.text(reading.text, DECISION_LOG_TEXT_MAX, true, true);
      return {
        ...common,
        form: 'legacy',
        command: reading.command,
        ownerSaid,
        text,
        textTruncated: store.truncated,
        channel: reading.channel,
        maskedTexts: store.maskedTexts,
      };
    }
    case 'plain': {
      const text = store.text(reading.text, DECISION_LOG_TEXT_MAX, true, true);
      return {
        ...common,
        form: 'plain',
        command: reading.command,
        ownerSaid: '',
        text,
        textTruncated: store.truncated,
        channel: null,
        maskedTexts: store.maskedTexts,
      };
    }
  }
}

/** A console-tracker decision as `owner_decisions` holds it (`DecisionRecord` of `@worker/db`, structurally). */
export interface TrackerDecisionFacts {
  readonly command: AnswerCommand;
  /** The owner's words on an option card (choices), the reason or note otherwise. */
  readonly text: string;
  readonly questions: readonly DecidedQuestion[] | null;
  readonly revision: string | null;
  readonly decidedAt: string;
  readonly via: 'web' | 'push';
}

export interface TrackerDecisionContext {
  readonly accountId: string;
  readonly projectSlug: string;
  readonly ownerDecision: { readonly id: number } | { readonly newestOfItem: number };
  readonly item: { readonly number: number; readonly key: string | null; readonly title: string };
  readonly epicNumber: number | null;
  /** The open ask's category first, then the item's `owner:*` labels (`trackerCategoriesOf`). */
  readonly categories: readonly OwnerCategory[];
  readonly decidedBy: DecisionLogDecider;
}

/** A console-tracker decision, appended in the batch of its `owner_decisions` row (form `tracker`). */
export function entryOfTrackerDecision(
  decision: TrackerDecisionFacts,
  context: TrackerDecisionContext,
): DecisionLogEntry {
  const store = new TextStore();
  const words = store.text(decision.text, DECISION_LOG_TEXT_MAX);
  const isCard = decision.questions !== null;
  const questions = store.questions(decision.questions);
  return {
    accountId: context.accountId,
    projectSlug: context.projectSlug,
    origin: { source: 'tracker', ownerDecision: context.ownerDecision },
    item: {
      number: context.item.number,
      key: context.item.key,
      title: store.text(context.item.title, DECISION_LOG_TITLE_MAX, false),
      // Built from slug and number when shown; never stored from text.
      url: null,
    },
    epicNumber: context.epicNumber,
    form: 'tracker',
    command: decision.command,
    ownerSaid: isCard ? words : '',
    text: isCard ? '' : words,
    textTruncated: store.truncated,
    questions,
    revision: decision.revision,
    categories: context.categories,
    kind: kindOf(context.categories),
    decidedBy: context.decidedBy,
    decidedAt: decision.decidedAt,
    via: decision.via,
    channel: 'team console',
    maskedTexts: store.maskedTexts,
  };
}

/** Every text an entry is found by: words, reason, questions and options, title, `#<number>` and the key. */
export function searchPartsOf(entry: DecisionLogEntry): string[] {
  return [
    entry.ownerSaid,
    entry.text,
    ...(entry.questions ?? []).flatMap((question) => [
      question.text,
      ...question.options.map((option) => option.text),
    ]),
    entry.item.title,
    String(entry.item.number),
    entry.item.key ?? '',
  ];
}

/** `decision_log.search_text` of an entry: derived here, never taken from a caller (#1327 §12). */
export function decisionSearchTextOf(entry: DecisionLogEntry): string {
  return normaliseSearchText(searchPartsOf(entry));
}
