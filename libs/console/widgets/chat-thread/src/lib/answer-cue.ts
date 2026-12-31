/**
 * «Нужен ваш ответ» (#1618): the thread may open at a tall reply's first line (#1643), so a card waiting for the
 * owner's answer can sit below the window or under the sticky composer. The pure half of the cue that says so.
 */

import type { ChatActionViewState } from '@shared/contracts';

/** Sub-pixel rounding the buttons' bottom may be off by and still count as above the composer. */
const ROUNDING_PX = 1;

/**
 * How far above the scroller the card watch reaches. The watch must also see a card that went from below the view to
 * above it in one jump (Home, a long fling): with the area reaching this far up, that jump crosses its threshold and
 * reports, where a window-sized area would see the card leave nothing and report nothing.
 */
export const CARD_WATCH_REACH_PX = 1_000_000;

/**
 * Whether a card in `state` waits for the owner's answer: the one place that says so, from the state alone and never
 * from the buttons a card happens to show. A finished, stale or expired card waits for nothing.
 */
export function waitsForAnswer(state: ChatActionViewState): boolean {
  return state === 'proposed';
}

/** Whether a card's buttons, `bottom` in the viewport, end below the free area's bottom (the composer's top edge). */
export function isBelowFreeArea(bottom: number, freeBottom: number): boolean {
  return bottom > freeBottom + ROUNDING_PX;
}

/** The waiting card the cue leads to: the first in the thread whose buttons are below the free area. */
export function firstCardBelowOf(waiting: readonly string[], below: ReadonlySet<string>): string | null {
  return waiting.find((id) => below.has(id)) ?? null;
}

/** What a screen keeps of the one before it when a tall card is read screen by screen: about two lines, at most half. */
const SCREEN_OVERLAP_PX = 48;

/** Lengths in the scroller's content coordinates, as `scrollTop` counts them. */
export interface CardPlacement {
  readonly cardTop: number;
  /** The bottom of the card's lowest button. */
  readonly buttonsBottom: number;
  readonly scrollTop: number;
  /** The scroller's visible height. */
  readonly viewportHeight: number;
  /** What the phone's top bar covers, and a breath below it. */
  readonly coveredTop: number;
  /** What the sticky composer (and the tab bar under it) covers at the bottom now, with the cue in its band. */
  readonly coveredBottom: number;
  /** A breath between the buttons and the composer. */
  readonly breath: number;
}

export interface CardJump {
  readonly top: number;
  /** The card's buttons show there; otherwise more of the card is still to come. */
  readonly showsButtons: boolean;
}

/**
 * The `scrollTop` that puts the card's buttons a breath above the composer, but never past text of the card the reader
 * has not had on screen: they confirm what the card says (#1555 shows a long one unfolded for that). A card that does
 * not fit is reached at its first line, then a screen at a time.
 */
export function cardJumpOf(placement: CardPlacement): CardJump {
  const { cardTop, scrollTop, coveredTop } = placement;
  const freeBottom = placement.viewportHeight - placement.coveredBottom;
  // Above the cue, not where it stood: a hand that taps on in the same spot must not meet an answer there.
  const atButtons = Math.max(0, placement.buttonsBottom + placement.breath - freeBottom);
  const seenUntil = scrollTop + freeBottom;
  const overlap = Math.min(SCREEN_OVERLAP_PX, Math.max(0, freeBottom - coveredTop) / 2);
  const next = Math.max(0, (cardTop < seenUntil ? seenUntil - overlap : cardTop) - coveredTop);
  const showsButtons = next <= scrollTop || atButtons <= next;
  return { top: showsButtons ? atButtons : next, showsButtons };
}
