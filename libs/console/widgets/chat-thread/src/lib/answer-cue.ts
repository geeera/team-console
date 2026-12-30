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

export interface CardPlacement {
  /** The bottom of the card's lowest button, in the scroller's content coordinates. */
  readonly buttonsBottom: number;
  /** The scroller's visible height. */
  readonly viewportHeight: number;
  /** What the sticky composer (and the tab bar under it) covers at the bottom. */
  readonly coveredBottom: number;
  /** A breath between the buttons and the composer. */
  readonly breath: number;
}

/**
 * The `scrollTop` that puts the card's buttons a breath above the composer. A card shorter than the free area is then
 * whole in view; a taller one shows its end, where the owner answers.
 */
export function cardScrollTopOf(placement: CardPlacement): number {
  return Math.max(
    0,
    placement.buttonsBottom + placement.breath - (placement.viewportHeight - placement.coveredBottom),
  );
}
