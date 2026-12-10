import type { OwnerQuestionDto } from '@shared/contracts';
import {
  changesOf,
  chosenOf,
  decidedLineOf,
  decisionChoicesOf,
  recommendedOf,
  withChoice,
} from './option-choices';

const QUESTIONS: readonly OwnerQuestionDto[] = [
  {
    number: 1,
    text: 'Which storage do we use?',
    options: [
      { letter: 'a', text: 'Cloudflare R2', recommended: true },
      { letter: 'b', text: 'SeaweedFS', recommended: false },
    ],
  },
  {
    number: 2,
    text: 'Who can answer from the phone?',
    options: [
      { letter: 'a', text: 'The owner only', recommended: false },
      { letter: 'b', text: 'The owner and an approver', recommended: true },
      { letter: 'c', text: 'Anyone', recommended: false },
    ],
  },
];
const [Q1, Q2] = QUESTIONS as [OwnerQuestionDto, OwnerQuestionDto];

describe('option choices (#1323)', () => {
  it('answers every question as recommended until the owner picks another option', () => {
    expect(recommendedOf(Q2)).toBe('b');
    expect(chosenOf(Q2, {})).toBe('b');
    expect(changesOf(QUESTIONS, {})).toEqual([]);
    expect(decisionChoicesOf(QUESTIONS, {})).toEqual([
      { number: 1, letter: 'a' },
      { number: 2, letter: 'b' },
    ]);
  });

  it('keeps a pick that differs, and drops it again when the recommendation is chosen back', () => {
    const changed = withChoice(Q2, {}, 'c');
    expect(changed).toEqual({ 2: 'c' });
    expect(changesOf(QUESTIONS, changed)).toEqual([{ number: 2, chosen: 'c', recommended: 'b' }]);
    expect(decisionChoicesOf(QUESTIONS, changed)).toEqual([
      { number: 1, letter: 'a' },
      { number: 2, letter: 'c' },
    ]);
    expect(withChoice(Q2, changed, 'b')).toEqual({});
  });

  it('never chooses a letter the question does not offer', () => {
    expect(chosenOf(Q1, { 1: 'h' })).toBe('a');
  });

  it('throws on a question without its recommendation: the read model never sends one', () => {
    expect(() =>
      recommendedOf({ ...Q1, options: Q1.options.map((o) => ({ ...o, recommended: false })) }),
    ).toThrow();
  });

  it('words the receipt: as recommended, the one change, or how many changed', () => {
    expect(decidedLineOf([])).toEqual({ key: 'answer.decision.receipt.recommended', params: {} });
    expect(decidedLineOf([{ number: 2, letter: 'c' }])).toEqual({
      key: 'answer.decision.receipt.changedOne',
      params: { n: 2, letter: 'c' },
    });
    expect(
      decidedLineOf([
        { number: 1, letter: 'b' },
        { number: 2, letter: 'c' },
      ]),
    ).toEqual({ key: 'answer.decision.receipt.changedMany', params: { n: 2 } });
  });
});
