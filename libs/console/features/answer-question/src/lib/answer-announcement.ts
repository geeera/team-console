import type { AnswerGiven } from './answer-question';

/** The catalogue's `translate`, so the line is built from whichever service the caller holds. */
export type Translate = (key: string, params?: Record<string, unknown>) => string;

/**
 * The polite line once an answer is recorded (UX spec §6.4): an option card's names what was decided, any other
 * answer its verb. Shared by the list and the queue, which adds where it goes next.
 */
export function answerAnnouncementOf({ item, response, changes }: AnswerGiven, translate: Translate): string {
  if (changes === null) {
    return translate('answer.announce', {
      n: item.number,
      verb: translate(`answer.command.${response.command}`),
    });
  }
  if (changes.length === 0) {
    return translate('answer.decision.announceRecommended', { n: item.number });
  }
  const list = changes
    .map((change) => translate('answer.decision.changeItem', { n: change.number, letter: change.letter }))
    .join(', ');
  return translate('answer.decision.announceChanged', { n: item.number, changes: list });
}
