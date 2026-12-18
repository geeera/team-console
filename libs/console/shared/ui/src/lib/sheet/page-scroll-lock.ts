// Apart from the locks in `sheet-scroll-lock.ts` (#1524): the shell and the update check read the lock on the first
// screen, and a bundler chunk holds whole modules, so the locks themselves would ride along into the initial bundle.

/**
 * Set on the root element while any sheet or dialog is open: the document is pinned then, and `overlay.css` stops
 * every `.tc-page-scroll` column.
 */
export const SCROLL_LOCK_ATTRIBUTE = 'data-tc-scroll-lock';
/**
 * Whether a sheet or dialog holds the page still. While it does, the document's scroll position is the lock's
 * (`<html>` is pinned and reads 0), not the owner's: a screen that remembers its position must not record it.
 */
export function isPageScrollLocked(document: Document): boolean {
  return document.documentElement.hasAttribute(SCROLL_LOCK_ATTRIBUTE);
}
