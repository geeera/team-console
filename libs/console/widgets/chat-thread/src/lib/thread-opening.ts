/**
 * Where a thread opens (#1643, design 1618 §Chat): at its end, as a messenger does — unless the newest message is a
 * reply taller than what the bars and the composer leave of the window, which then starts at its first line, so the owner reads it from the top instead of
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
  /** What stays clear above the row: the sticky top bar where there is one, and a breath of margin. */
  readonly clearTop: number;
  /** What the sticky composer (and the tab bar under it) covers at the bottom. */
  readonly coveredBottom: number;
  /** The scroller's full content height: where "the end" is. */
  readonly scrollHeight: number;
}

export function opensAtFirstLine(opening: ThreadOpening): boolean {
  // A layout without heights (a hidden tab, a spec) says nothing: the end it is.
  return (
    opening.newestIsReply &&
    opening.rowHeight > 0 &&
    opening.viewportHeight > 0 &&
    opening.rowHeight > opening.viewportHeight - opening.clearTop - opening.coveredBottom
  );
}

/** The `scrollTop` that puts the row's first line under what stays clear at the top: «Новый ответ» goes there too. */
export function firstLineScrollTopOf(opening: ThreadOpening): number {
  return Math.max(0, opening.rowTop - opening.clearTop);
}

/** The `scrollTop` the thread opens at. */
export function openingScrollTopOf(opening: ThreadOpening): number {
  return opensAtFirstLine(opening) ? firstLineScrollTopOf(opening) : opening.scrollHeight;
}
