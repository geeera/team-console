import type { DecisionChoice, OwnerQuestionDto } from '@shared/contracts';

/**
 * The owner's picks on an option card (#1323): question number → the letter chosen where it differs from the team's
 * recommendation. A question absent from the map is answered as recommended, so "nothing changed" is the empty map
 * and a reset is `{}`.
 */
export type Overrides = Readonly<Record<number, string>>;

/** One question whose choice differs from the recommendation. */
export interface ChangedChoice {
  readonly number: number;
  readonly chosen: string;
  readonly recommended: string;
}

/** The team's one recommended letter; the read model guarantees exactly one per question. */
export function recommendedOf(question: OwnerQuestionDto): string {
  const recommended = question.options.find((option) => option.recommended);
  if (recommended === undefined) {
    throw new Error(`question ${question.number} has no recommended option`);
  }
  return recommended.letter;
}

/** The letter the owner has chosen on a question: the override, else the recommendation. */
export function chosenOf(question: OwnerQuestionDto, overrides: Overrides): string {
  const override = overrides[question.number];
  return override !== undefined && question.options.some((option) => option.letter === override)
    ? override
    : recommendedOf(question);
}

/** `overrides` after choosing `letter` on `question`; choosing the recommendation drops the override. */
export function withChoice(question: OwnerQuestionDto, overrides: Overrides, letter: string): Overrides {
  const next: Record<number, string> = { ...overrides };
  if (letter === recommendedOf(question)) {
    delete next[question.number];
  } else {
    next[question.number] = letter;
  }
  return next;
}

/** The questions whose choice differs from the recommendation, in question order. */
export function changesOf(
  questions: readonly OwnerQuestionDto[],
  overrides: Overrides,
): readonly ChangedChoice[] {
  return questions
    .map((question) => ({
      number: question.number,
      chosen: chosenOf(question, overrides),
      recommended: recommendedOf(question),
    }))
    .filter((change) => change.chosen !== change.recommended);
}

/** What an approve sends: every question once, with the letter chosen on it (`DecisionBinding.choices`). */
export function decisionChoicesOf(
  questions: readonly OwnerQuestionDto[],
  overrides: Overrides,
): DecisionChoice[] {
  return questions.map((question) => ({ number: question.number, letter: chosenOf(question, overrides) }));
}

/** A catalogue key with its parameters. */
export interface CopyLine {
  readonly key: string;
  readonly params: Readonly<Record<string, number | string>>;
}

/**
 * What an option card's receipt says was decided (UX spec §2.5): «Как рекомендовано», the one changed question, or how
 * many changed. Shared by the list's receipt and the task screen's.
 */
export function decidedLineOf(
  changes: readonly { readonly number: number; readonly letter: string }[],
): CopyLine {
  const [first] = changes;
  if (first === undefined) {
    return { key: 'answer.decision.receipt.recommended', params: {} };
  }
  return changes.length === 1
    ? { key: 'answer.decision.receipt.changedOne', params: { n: first.number, letter: first.letter } }
    : { key: 'answer.decision.receipt.changedMany', params: { n: changes.length } };
}
