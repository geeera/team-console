import type { Router } from '@angular/router';

/** Text entry, whose Escape belongs to it: a field cancels its own edit, a list box closes itself (#1517 P1-7). */
const OWN_ESCAPE = [
  'input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="reset"], [type="range"])',
  'textarea',
  'select',
  '[contenteditable]:not([contenteditable="false"])',
  '[role="combobox"]',
].join(', ');

/**
 * Whether an Escape that reached a pane (a task, the team run) beside the board should close it. Not when something
 * inside already handled it, nor when it came from a field: there it cancels only the field's own edit, which asks
 * before throwing typed text away.
 */
export function closesPaneOn(event: Event): boolean {
  if (event.defaultPrevented) {
    return false;
  }
  const target = event.target;
  return !(target instanceof Element && target.closest(OWN_ESCAPE) !== null);
}

/** How long a closed pane waits for the board to draw the link that opened it. */
const OPENER_WAIT_MS = 5000;

/**
 * The one watch still pending, if any (#1548): no page holds `returnFocusToOpener`'s lifetime — the pane that
 * started it is gone by the time it runs, destroyed by the very navigation that opened the watch — so instead each
 * new call stops the previous one. Without this, closing a task then picking another one before the first watch
 * settles could still find the first task's own row once the board redraws, and steal focus there from whatever
 * the owner is doing next.
 */
let pendingWatch: (() => void) | null = null;

/**
 * After a pane closed, puts focus back on the link that opened it (#1517 P2-7): the board row of a task, the run's
 * line. The board beside a pane is drawn afresh by the next route, and its rows can come after a read, so this
 * watches `root` until a link to `paneUrl` is there. It acts only while focus is lost (on `<body>`), so a place
 * the owner has moved to since is never taken away; with no such link in time, `root` itself takes focus, so the
 * next Tab starts in the content rather than at the skip link.
 */
export function returnFocusToOpener(root: HTMLElement, paneUrl: string, waitMs = OPENER_WAIT_MS): () => void {
  pendingWatch?.();

  const view = root.ownerDocument;
  const isLost = (): boolean => view.activeElement === null || view.activeElement === view.body;
  const opener = (): HTMLElement | null =>
    Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href]')).find(
      (link) => link.getAttribute('href') === paneUrl,
    ) ?? null;

  let observer: MutationObserver | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = (): void => {
    if (pendingWatch === stop) {
      pendingWatch = null;
    }
    observer?.disconnect();
    observer = null;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const settle = (): boolean => {
    if (!isLost()) {
      stop();
      return true;
    }
    const link = opener();
    if (link === null) {
      return false;
    }
    stop();
    link.focus();
    return true;
  };

  if (settle()) {
    return stop;
  }
  observer = new MutationObserver(() => void settle());
  observer.observe(root, { childList: true, subtree: true });
  timer = setTimeout(() => {
    stop();
    if (isLost()) {
      root.focus();
    }
  }, waitMs);
  pendingWatch = stop;
  return stop;
}

/** The shell's `<main>`: the board a pane closes onto is drawn inside it. */
const MAIN_ID = 'tc-main';

/**
 * Closes a pane by navigating to `commands` (the board), then returns focus to what opened it. The pane's own URL
 * is read before it goes, since the link that opened it points there.
 */
export async function closePane(
  router: Router,
  document: Document,
  commands: readonly unknown[],
): Promise<void> {
  const paneUrl = router.url;
  const hasNavigated = await router.navigate([...commands]);
  const main = document.getElementById(MAIN_ID);
  if (hasNavigated && main !== null) {
    returnFocusToOpener(main, paneUrl);
  }
}
