import type { InboxItemDto, OwnerQuestionDto } from '@shared/contracts';
import { ownerQuestionsOf, ownerQuestionsRevisionOf } from '@shared/owner-grammar';
import { plainOf } from './question-context';

/** Longest question and option text on a card, in code points; the grammar's own caps are looser. */
export const OWNER_QUESTION_CARD_LIMITS = Object.freeze({ question: 500, option: 300 });

/**
 * The owner questions of a team-written body as the card shows them (#1321): bounded one-line plain text, markup and
 * invisible characters removed. `null` without a valid section, or when any text comes out empty: a question the card
 * cannot show whole is not shown at all, so the owner never approves a recommendation they could not read.
 */
export function ownerQuestionsDtoOf(body: string): OwnerQuestionDto[] | null {
  const reading = ownerQuestionsOf(body);
  if (reading.kind !== 'questions') {
    return null;
  }
  const questions: OwnerQuestionDto[] = [];
  for (const question of reading.questions) {
    const text = plainOf([question.text], OWNER_QUESTION_CARD_LIMITS.question, true);
    const options = question.options.map((option) => ({
      letter: option.letter,
      text: plainOf([option.text], OWNER_QUESTION_CARD_LIMITS.option, true),
      recommended: option.recommended,
    }));
    if (text === null || options.some((option) => option.text === null)) {
      return null;
    }
    questions.push({
      number: question.number,
      text,
      options: options.map((option) => ({ ...option, text: option.text ?? '' })),
    });
  }
  return questions;
}

/**
 * The item's `ownerQuestions` field: present only when there are questions to show, so the many items without any
 * keep the shape they had before #1321 (and the golden read-model fixtures with it). `null` body: an outsider's.
 */
export function ownerQuestionsFieldOf(body: string | null): { readonly ownerQuestions?: OwnerQuestionDto[] } {
  const questions = body === null ? null : ownerQuestionsDtoOf(body);
  return questions === null ? {} : { ownerQuestions: questions };
}

/**
 * The items with `ownerQuestionsRevision` set on each one that carries `ownerQuestions` (#1323): the revision the
 * owner's answer binds to. An async pass after the synchronous builders (the digest is Web Crypto's), applied by every
 * reader that returns inbox items; the builders' golden fixtures stay as they are.
 */
export async function withOwnerQuestionsRevisions<T extends InboxItemDto>(items: readonly T[]): Promise<T[]> {
  return Promise.all(
    items.map(async (item) =>
      item.ownerQuestions === undefined || item.ownerQuestions === null
        ? item
        : { ...item, ownerQuestionsRevision: await ownerQuestionsRevisionOf(item.ownerQuestions) },
    ),
  );
}
