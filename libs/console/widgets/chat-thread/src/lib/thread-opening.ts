/**
 * Where a thread opens (#1643, design 1618 §Chat): at its end, as a messenger does — unless the newest message is a
 * reply taller than the window, which then starts at its first line, so the owner reads it from the top instead of
 * from its last words.
 */

export interface ThreadOpening {
  /** The newest row is the PM's reply (not the owner's words, not a send on its way). */
  readonly newestIsReply: boolean;
  /** The newest row's top edge, in the scroller's content coordinates. */
  readonly rowTop: number;
  readonly rowHeight: number;
  /** The scroller's visible height. */
  readonly viewportHeight: number;
  /** The scroller's full content height: where "the end" is. */
  readonly scrollHeight: number;
}

/** The room the composer and a breath of margin take from a reply before it counts as taller than the window. */
export const OPENING_ALLOWANCE_PX = 48;
/** The gap left over a reply that opens at its first line. */
export const OPENING_GAP_PX = 20;

export function opensAtFirstLine(opening: ThreadOpening): boolean {
  // A layout without heights (a hidden tab, a spec) says nothing: the end it is.
  return (
    opening.newestIsReply &&
    opening.rowHeight > 0 &&
    opening.viewportHeight > 0 &&
    opening.rowHeight > opening.viewportHeight - OPENING_ALLOWANCE_PX
  );
}

/** The `scrollTop` the thread opens at. */
export function openingScrollTopOf(opening: ThreadOpening): number {
  return opensAtFirstLine(opening) ? Math.max(0, opening.rowTop - OPENING_GAP_PX) : opening.scrollHeight;
}
