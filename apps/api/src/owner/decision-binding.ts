import type { DecidedQuestion, DecisionChoice, OwnerCategory, OwnerQuestionDto } from '@shared/contracts';
import { ownerQuestionsRevisionOf, sensitiveCategoriesOf } from '@shared/owner-grammar';
import type { ProblemInit } from '@worker/core';

/**
 * The server's side of an answer on an option card (#1323), shared by the answer route (GitHub mode), the batch
 * route and the tracker decisions route: the live questions are re-read and their revision recomputed before every
 * write, the choices are judged against them, and a sensitive decision needs the owner's confirmation. Each refusal
 * here writes nothing.
 */

/** 409 `question-changed`: the live questions are not the ones the client showed. */
export function questionChanged(revision: string | null): ProblemInit {
  return {
    type: 'question-changed',
    title: 'The question changed',
    status: 409,
    detail:
      revision === null
        ? 'The item no longer asks these questions; read it again'
        : 'The questions or their recommendations changed since they were read; read the item again',
    extensions: { revision },
  };
}

/** 409 `already-answered`: this revision of the questions has an answer; `ref` names it (comment URL or decision id). */
export function alreadyAnswered(
  ref: { readonly url: string } | { readonly decisionId: number },
  decidedAt: string,
): ProblemInit {
  return {
    type: 'already-answered',
    title: 'Already answered',
    status: 409,
    detail: 'These questions were answered already; to ask again, the team changes them',
    extensions: { ...ref, decidedAt },
  };
}

function choicesInvalid(detail: string): ProblemInit {
  return {
    type: 'answer-choices-invalid',
    title: 'The choices do not fit the questions',
    status: 422,
    detail,
    extensions: { field: 'decision.choices' },
  };
}

/** The live questions' revision, or the refusal when the item holds none or other ones than `revision`. */
export async function revisionProblem(
  live: readonly OwnerQuestionDto[] | null,
  revision: string,
): Promise<{ readonly revision: string } | ProblemInit> {
  if (live === null) {
    return questionChanged(null);
  }
  const current = await ownerQuestionsRevisionOf(live);
  return current === revision ? { revision: current } : questionChanged(current);
}

/** The team's recommendation of a live question: the grammar guarantees exactly one. */
function recommendedOf(question: OwnerQuestionDto): string {
  const recommended = question.options.find((option) => option.recommended);
  if (recommended === undefined) {
    throw new Error('an owner question without its recommendation reached a decision');
  }
  return recommended.letter;
}

/**
 * The record's questions: every live question with all its options as the owner saw them, the recommendation and the
 * choice. `choices` absent: every question as recommended (the batch). A choice that names no live question or
 * option, or a question left out, is the 422 problem.
 */
export function decidedQuestionsOf(
  live: readonly OwnerQuestionDto[],
  choices: readonly DecisionChoice[] | null,
): DecidedQuestion[] | ProblemInit {
  if (choices !== null) {
    const numbers = new Set(live.map((question) => question.number));
    if (choices.some((choice) => !numbers.has(choice.number))) {
      return choicesInvalid('A choice names a question the item does not ask');
    }
    if (choices.length !== live.length) {
      return choicesInvalid('Every question is chosen once');
    }
  }
  const decided: DecidedQuestion[] = [];
  for (const question of live) {
    const recommended = recommendedOf(question);
    const chosen =
      choices === null ? recommended : choices.find((choice) => choice.number === question.number)?.letter;
    if (chosen === undefined || !question.options.some((option) => option.letter === chosen)) {
      return choicesInvalid(`Question ${question.number} has no such option`);
    }
    decided.push({
      number: question.number,
      text: question.text,
      options: question.options.map((option) => ({ letter: option.letter, text: option.text })),
      recommended,
      chosen,
    });
  }
  return decided;
}

/** 422 `answer-confirmation-required` naming the sensitive categories, or `null` when none needs it or it was given. */
export function confirmationProblem(
  categories: readonly OwnerCategory[],
  confirmed: boolean,
): ProblemInit | null {
  const sensitive = sensitiveCategoriesOf(categories);
  if (sensitive.length === 0 || confirmed) {
    return null;
  }
  return {
    type: 'answer-confirmation-required',
    title: 'The owner confirms this decision first',
    status: 422,
    detail: 'A decision about money, legal exposure, access or a release is confirmed before it is written',
    extensions: { categories: sensitive },
  };
}

export function isProblemInit(value: unknown): value is ProblemInit {
  return typeof value === 'object' && value !== null && 'type' in value && 'status' in value;
}
