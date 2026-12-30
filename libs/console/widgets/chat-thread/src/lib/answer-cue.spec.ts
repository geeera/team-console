import { cardScrollTopOf, firstCardBelowOf, isBelowFreeArea, waitsForAnswer } from './answer-cue';

describe('answer cue', () => {
  it('counts only an open proposal as waiting for the owner’s answer', () => {
    expect(waitsForAnswer('proposed')).toBe(true);
    for (const state of ['confirmed', 'executed', 'stale', 'dismissed', 'expired'] as const) {
      expect(waitsForAnswer(state)).toBe(false);
    }
  });

  it('counts buttons as below only when they end under the composer’s top edge, past a pixel of rounding', () => {
    expect(isBelowFreeArea(601, 600)).toBe(false);
    expect(isBelowFreeArea(600.5, 600)).toBe(false);
    expect(isBelowFreeArea(602, 600)).toBe(true);
    expect(isBelowFreeArea(100, 600)).toBe(false);
  });

  it('leads to the first waiting card below, in thread order, and to none when none is below', () => {
    expect(firstCardBelowOf(['a', 'b', 'c'], new Set(['c', 'b']))).toBe('b');
    expect(firstCardBelowOf(['a'], new Set())).toBeNull();
    // A card below that no longer waits (answered, expired) is not led to.
    expect(firstCardBelowOf(['a'], new Set(['z']))).toBeNull();
  });

  it('puts the buttons a breath above the composer, never above the thread’s start', () => {
    expect(
      cardScrollTopOf({ buttonsBottom: 2000, viewportHeight: 780, coveredBottom: 180, breath: 12 }),
    ).toBe(2000 + 12 - 600);
    expect(cardScrollTopOf({ buttonsBottom: 300, viewportHeight: 780, coveredBottom: 180, breath: 12 })).toBe(
      0,
    );
  });
});
