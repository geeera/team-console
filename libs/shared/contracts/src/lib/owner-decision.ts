import type { OwnerCategory } from './batch-answer';

/**
 * The record of an owner's decision on an option card (#1323): every question with all its options, the team's
 * recommendation and the owner's choice, written from the texts the owner saw (the card's bounded plain text). It is
 * self-contained, so a later edit of the issue body cannot change what the owner decided. #1323 writes it (GitHub mode:
 * `decisionComment` of `@shared/owner-grammar`; console tracker: the `owner_decisions` row, migration 0065), #1327
 * reads it.
 */

/** Letters of an option card, in order (`OWNER_OPTIONS_MAX` = 8). */
export const DECISION_LETTERS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
/** Questions one decision may answer (`OWNER_QUESTIONS_MAX`). */
export const DECISION_QUESTIONS_MAX = 20;
/** The card's bounds (`OWNER_QUESTION_CARD_LIMITS`), in code points: what the record and the SQL trigger accept. */
export const DECIDED_QUESTION_TEXT_MAX = 500;
export const DECIDED_OPTION_TEXT_MAX = 300;
/** A revision: the lowercase hex SHA-256 of the canonical question set (`ownerQuestionsRevisionOf`). */
export const DECISION_REVISION_PATTERN = /^[0-9a-f]{64}$/;

export interface DecidedOption {
  /** `a`–`h`, in order without gaps. */
  readonly letter: string;
  /** The card's plain text, at most 300 code points. */
  readonly text: string;
}

export interface DecidedQuestion {
  /** 1–20, in order without gaps. */
  readonly number: number;
  /** The card's plain text, at most 500 code points. */
  readonly text: string;
  /** Every option the owner saw, 2–8. */
  readonly options: readonly DecidedOption[];
  /** The letter of the team's one recommendation. */
  readonly recommended: string;
  /** The letter the owner chose. */
  readonly chosen: string;
}

/** Where a decision was written down, as the head line of a decision comment names it. */
export type DecisionChannel = 'team console' | 'hub chat' | 'team chat';

/**
 * The channel of a console decision the owner gave from the PM chat (#1553 slice 4). Never stored and never read from a
 * comment: the Worker derives it from the chat action that names the decision.
 */
export type ChatDecisionChannel = 'chat';

export interface OwnerDecisionRecord {
  /** v1: choices ride only on an approve. */
  readonly command: 'approve';
  readonly questions: readonly DecidedQuestion[];
  /**
   * One line, verbatim; the button label when the owner typed nothing. Console-tracker mode keeps it in the decision's
   * `text` (`DecisionDto.text`), the tracker decision's only field for the owner's words.
   */
  readonly ownerSaid: string;
  /** Every `owner:*` label (or the open ask's category), in `OWNER_CATEGORIES` order. */
  readonly categories: readonly OwnerCategory[];
  readonly via: 'web' | 'push';
  /** 64 lowercase hex: the revision of the question set the owner answered. */
  readonly revision: string;
  /** ISO 8601 UTC instant; the comment carries the date only. */
  readonly decidedAt: string;
  readonly item: {
    readonly slug: string;
    readonly number: number;
    readonly key: string | null;
    readonly url: string | null;
  };
}

/** One question's choice as the client sends it. */
export interface DecisionChoice {
  readonly number: number;
  readonly letter: string;
}

/**
 * What the client sends with an answer on an option card, in both tracker modes: the revision of the question set it
 * showed, the choices (an approve: every question once; a reject: none) and whether the owner confirmed a sensitive
 * decision. The server re-reads the item and refuses a write that does not match.
 */
export interface DecisionBinding {
  readonly revision: string;
  readonly choices?: readonly DecisionChoice[];
  readonly confirmed: boolean;
}

/** Why a `decision` member was refused at the request's shape, with the member to fix. */
export interface DecisionBindingRefusal {
  readonly field: string;
  readonly detail: string;
}

const BINDING_KEYS: ReadonlySet<string> = new Set(['revision', 'choices', 'confirmed']);
const CHOICE_KEYS: ReadonlySet<string> = new Set(['number', 'letter']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isDecisionRevision(value: unknown): value is string {
  return typeof value === 'string' && DECISION_REVISION_PATTERN.test(value);
}

function isDecisionLetter(value: unknown): value is string {
  return typeof value === 'string' && (DECISION_LETTERS as readonly string[]).includes(value);
}

function refusal(field: string, detail: string): DecisionBindingRefusal {
  return { field, detail };
}

/** The `choices` of an approve on their shape alone, or why they were refused. */
export function decisionChoicesOf(value: unknown): readonly DecisionChoice[] | DecisionBindingRefusal {
  const field = 'decision.choices';
  if (!Array.isArray(value) || value.length === 0 || value.length > DECISION_QUESTIONS_MAX) {
    return refusal(field, `choices must list 1 to ${DECISION_QUESTIONS_MAX} questions`);
  }
  const choices: DecisionChoice[] = [];
  for (const choice of value) {
    if (!isRecord(choice) || Object.keys(choice).some((key) => !CHOICE_KEYS.has(key))) {
      return refusal(field, 'a choice is exactly { number, letter }');
    }
    const { number, letter } = choice;
    if (
      typeof number !== 'number' ||
      !Number.isInteger(number) ||
      number < 1 ||
      number > DECISION_QUESTIONS_MAX
    ) {
      return refusal(field, `a choice's number is a question number from 1 to ${DECISION_QUESTIONS_MAX}`);
    }
    if (!isDecisionLetter(letter)) {
      return refusal(field, "a choice's letter is one of a to h");
    }
    if (choices.some((known) => known.number === number)) {
      return refusal(field, 'every question is chosen once');
    }
    choices.push({ number, letter });
  }
  return choices;
}

/**
 * The `decision` member of an answer or a tracker decision, judged on its shape alone (unknown members, the revision's
 * form, a question chosen twice, a letter outside a–h). Whether the choices fit the live questions is the route's,
 * after it re-read the item.
 */
export function decisionBindingOf(value: unknown): DecisionBinding | DecisionBindingRefusal {
  if (!isRecord(value)) {
    return refusal('decision', 'decision must be an object with revision and confirmed');
  }
  const unknown = Object.keys(value).find((key) => !BINDING_KEYS.has(key));
  if (unknown !== undefined) {
    return refusal('decision', 'decision carries only revision, choices and confirmed');
  }
  if (!isDecisionRevision(value['revision'])) {
    return refusal('decision.revision', 'revision must be 64 lowercase hex characters');
  }
  if (typeof value['confirmed'] !== 'boolean') {
    return refusal('decision.confirmed', 'confirmed must be true or false');
  }
  if (value['choices'] === undefined) {
    return { revision: value['revision'], confirmed: value['confirmed'] };
  }
  const choices = decisionChoicesOf(value['choices']);
  return 'field' in choices
    ? choices
    : { revision: value['revision'], choices, confirmed: value['confirmed'] };
}

/** A binding or why its shape was refused: the refusal is the one with a `field`. */
export function isDecisionBindingRefusal(
  value: DecisionBinding | DecisionBindingRefusal,
): value is DecisionBindingRefusal {
  return 'field' in value;
}

/**
 * The rules between a binding and the rest of its request: choices ride on an approve only, and an approve on an option
 * card carries them. `wordsIn` names where the owner's words go: the answer route has `ownerSaid` for them, so `text`
 * next to choices is refused there; the tracker's decision has no other field, so its `text` holds them verbatim.
 */
export function decisionRequestRefusal(
  command: string,
  text: string,
  binding: DecisionBinding,
  wordsIn: 'ownerSaid' | 'text' = 'ownerSaid',
): DecisionBindingRefusal | null {
  if (binding.choices !== undefined && command !== 'approve') {
    return refusal('decision.choices', 'only an approve carries choices');
  }
  if (binding.choices === undefined && command === 'approve') {
    return refusal('decision.choices', 'an approve on an option card chooses every question');
  }
  if (wordsIn === 'ownerSaid' && binding.choices !== undefined && text.trim() !== '') {
    return refusal('text', 'the owner’s words go in ownerSaid when choices are sent');
  }
  return null;
}
