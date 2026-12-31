import { cardJumpOf, firstCardBelowOf, isBelowFreeArea, waitsForAnswer } from './answer-cue';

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

  describe('where the jump to a card lands', () => {
    /** 780 px of window, 60 covered by the top bar and its breath, 180 by the composer: 540 free. */
    const view = {
      scrollTop: 1000,
      viewportHeight: 780,
      coveredTop: 60,
      coveredBottom: 180,
      coveredAtButtons: 180,
      breath: 12,
    };

    it('puts the buttons a breath above the composer when the whole card fits, never above the thread’s start', () => {
      expect(cardJumpOf({ ...view, cardTop: 1700, buttonsBottom: 2000 })).toEqual({
        top: 2000 + 12 - 600,
        showsButtons: true,
      });
      expect(cardJumpOf({ ...view, scrollTop: 0, cardTop: 100, buttonsBottom: 500 })).toEqual({
        top: 0,
        showsButtons: true,
      });
    });

    it('stops at the first line of a card taller than the free area that the reader has not seen yet', () => {
      expect(cardJumpOf({ ...view, cardTop: 1700, buttonsBottom: 3500 })).toEqual({
        top: 1700 - 60,
        showsButtons: false,
      });
    });

    it('then goes on by a screen that keeps two lines of the last one, until the buttons show', () => {
      const card = { cardTop: 1700, buttonsBottom: 3000 };
      const first = cardJumpOf({ ...view, ...card });
      const second = cardJumpOf({ ...view, ...card, scrollTop: first.top });
      expect(second).toEqual({ top: first.top + 540 - 48, showsButtons: false });
      expect(cardJumpOf({ ...view, ...card, scrollTop: second.top })).toEqual({
        top: 3000 + 12 - 600,
        showsButtons: true,
      });
    });

    it('counts the room the cue frees when it goes: a card that fits then needs one jump', () => {
      const card = { cardTop: 1700, buttonsBottom: 1700 + 560 };
      expect(cardJumpOf({ ...view, ...card }).showsButtons).toBe(false);
      expect(cardJumpOf({ ...view, ...card, coveredAtButtons: 128 })).toEqual({
        top: 2260 + 12 - 652,
        showsButtons: true,
      });
    });

    it('does not count text behind the cue as seen', () => {
      const placement = { ...view, coveredAtButtons: 128, cardTop: 1000, buttonsBottom: 5000 };
      expect(cardJumpOf(placement).top).toBe(1000 + 600 - 48 - 60);
    });

    it('goes straight to the buttons when what lies between was on screen already', () => {
      expect(cardJumpOf({ ...view, cardTop: 1200, buttonsBottom: 2000 })).toEqual({
        top: 2000 + 12 - 600,
        showsButtons: true,
      });
    });

    it('still moves on where almost nothing is free, as over an open keyboard', () => {
      const cramped = { ...view, coveredBottom: 700, coveredAtButtons: 700 };
      expect(cardJumpOf({ ...cramped, cardTop: 900, buttonsBottom: 2000 })).toEqual({
        top: 2000 + 12 - 80,
        showsButtons: true,
      });
    });
  });
});
