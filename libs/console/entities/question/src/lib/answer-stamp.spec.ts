import type { AnswerCommand } from '@shared/contracts';
import { answerStampOf } from './answer-stamp';

describe('answerStampOf', () => {
  it('presses a positive stamp for the answers that let the team go on', () => {
    const commands: AnswerCommand[] = ['approve', 'go', 'override'];
    expect(commands.map(answerStampOf)).toEqual(['positive', 'positive', 'positive']);
  });

  it('presses a negative stamp for reject and no-go, a neutral one for done', () => {
    expect(answerStampOf('reject')).toBe('negative');
    expect(answerStampOf('no-go')).toBe('negative');
    expect(answerStampOf('done')).toBe('neutral');
  });
});
