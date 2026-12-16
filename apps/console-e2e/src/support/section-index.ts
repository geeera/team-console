import type { Page } from '@playwright/test';

/**
 * The page's scroll position has come to rest: it held for five frames in a row. A section index (#1423 S4b) reads
 * the section at the reading line after a scroll, so a spec waits for this, never a time. The shell lets the
 * document scroll on a wide screen, so this reads the document's scroller.
 */
export async function scrollSettled(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const scroller = document.scrollingElement ?? document.documentElement;
        let last = Number.NaN;
        let still = 0;
        const step = (): void => {
          const top = scroller.scrollTop;
          still = top === last ? still + 1 : 0;
          last = top;
          if (still >= 5) {
            resolve();
          } else {
            requestAnimationFrame(step);
          }
        };
        requestAnimationFrame(step);
      }),
  );
}

/** Scrolls the page as the owner would, to `top` or to its end, and waits for it to rest. */
export async function scrollPageTo(page: Page, top: number | 'end'): Promise<void> {
  await page.evaluate((to) => {
    const scroller = document.scrollingElement ?? document.documentElement;
    scroller.scrollTo({ top: to === 'end' ? scroller.scrollHeight : to, behavior: 'instant' });
  }, top);
  await scrollSettled(page);
}
