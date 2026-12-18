// Not in the barrel: the section index's own rule, exported for its spec alone (#1423 S9b).

/**
 * The section being read (#1423 S4b): the last one whose top has passed the reading line (the scroller's top plus
 * the `--jump-margin` a jump leaves above a heading), the first one while none has, and the last one once the page is
 * scrolled to its end, so a short last section is reachable. `tops` are the sections' tops in index order, `null` for
 * a section not on the page; the answer is an index into `tops`, `-1` when none is on the page.
 */
export function readingSectionOf(tops: readonly (number | null)[], line: number, isAtEnd: boolean): number {
  const present = tops.flatMap((top, at) => (top === null ? [] : [at]));
  if (present.length === 0) {
    return -1;
  }
  if (isAtEnd) {
    return present[present.length - 1] ?? -1;
  }
  let reading = present[0] ?? -1;
  for (const at of present) {
    if ((tops[at] ?? Number.POSITIVE_INFINITY) <= line) {
      reading = at;
    }
  }
  return reading;
}
