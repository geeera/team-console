import type { QuestionItem } from '@console/entities/question';
import type { AnswerResponse } from '@shared/contracts';
import { answerAnnouncementOf } from './answer-announcement';
import type { AnswerGiven } from './answer-question';

const item = { number: 412 } as QuestionItem;

function given(command: AnswerResponse['command'], changes: AnswerGiven['changes']): AnswerGiven {
  return {
    item,
    response: { commentId: 1, url: '', section: 'question', command, replayed: false },
    changes,
  };
}

/** Renders a key with its params, so the test reads which line was chosen and what went into it. */
function translate(key: string, params?: Record<string, unknown>): string {
  return params === undefined ? key : `${key}(${JSON.stringify(params)})`;
}

describe('answerAnnouncementOf', () => {
  it('names the verb of a plain answer', () => {
    expect(answerAnnouncementOf(given('reject', null), translate)).toBe(
      'answer.announce({"n":412,"verb":"answer.command.reject"})',
    );
  });

  it('says «как рекомендовано» for an option card answered as recommended', () => {
    expect(answerAnnouncementOf(given('approve', []), translate)).toBe(
      'answer.decision.announceRecommended({"n":412})',
    );
  });

  it('lists every changed question of an option card', () => {
    const line = answerAnnouncementOf(
      given('approve', [
        { number: 2, letter: 'b' },
        { number: 3, letter: 'c' },
      ]),
      translate,
    );
    expect(line).toBe(
      'answer.decision.announceChanged({"n":412,"changes":"answer.decision.changeItem({\\"n\\":2,\\"letter\\":\\"b\\"}), answer.decision.changeItem({\\"n\\":3,\\"letter\\":\\"c\\"})"})',
    );
  });
});
