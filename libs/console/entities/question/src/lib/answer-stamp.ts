import type { CardStamp } from '@console/shared/ui';
import type { AnswerCommand } from '@shared/contracts';

/** How long the ink stamp shows on an answered card before it folds into its receipt or the next card (ADR 0002). */
export const STAMP_HOLD_MS = 900;

const STAMPS: Readonly<Record<AnswerCommand, CardStamp>> = {
  approve: 'positive',
  go: 'positive',
  override: 'positive',
  done: 'neutral',
  reject: 'negative',
  'no-go': 'negative',
};

/** The ink an answer presses on its card: the list's and the queue's stamp, and the receipt's tone. */
export function answerStampOf(command: AnswerCommand): CardStamp {
  return STAMPS[command];
}
