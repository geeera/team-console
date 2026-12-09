import type { Page, Route } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { attachWorkerState, expectAppStarted, openInstalled } from './support/service-worker';

/**
 * An installed PWA whose start hangs behind the service worker (#1316): the main bundle never arrives, Angular never
 * runs, and the screen stays blank. `public/boot-watchdog.js` reloads once; if the start hangs again it shows an error
 * with a manual reload, never a loop.
 *
 * The main bundle is taken out of the worker's cache so the worker has to fetch it, and that fetch is held in
 * `context.route`. The worker shares one in-flight fetch per URL among every page that asks, so a held fetch is let go
 * only when the test says so: with the watchdog's reload in the first test, by hand in the second.
 */

const MARK_KEY = 'tc.boot-reload.v1';
const WATCHDOG_RELOAD = '[boot] the app did not start; loading it once more';

const markOf = (page: Page): Promise<string | null> =>
  page.evaluate((key) => sessionStorage.getItem(key), MARK_KEY);

/** The installed main bundle's path, taken out of every worker cache. */
async function evictMainBundle(page: Page): Promise<string> {
  const pathname = await page.evaluate(() => {
    const main = document.querySelector<HTMLScriptElement>('script[type="module"][src*="main-"]');
    return main === null ? null : new URL(main.src).pathname;
  });
  if (pathname === null) {
    throw new Error('the shell has no main bundle script');
  }
  const evicted = await page.evaluate(async (wanted) => {
    let count = 0;
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        if (new URL(request.url).pathname === wanted) {
          await cache.delete(request);
          count += 1;
        }
      }
    }
    return count;
  }, pathname);
  expect(evicted, 'the main bundle was in the worker cache').toBeGreaterThan(0);
  return pathname;
}

interface HeldFetches {
  /** How many fetches of the main bundle were held. */
  readonly count: () => number;
  /** Lets every held fetch, and every later one, through to the server. */
  readonly release: () => Promise<void>;
}

async function holdMainBundle(page: Page, pathname: string): Promise<HeldFetches> {
  const held: Route[] = [];
  let isReleased = false;
  await page.context().route(
    (url) => url.pathname === pathname,
    async (route) => {
      if (isReleased) {
        await route.fallback();
        return;
      }
      held.push(route);
    },
  );
  return {
    count: () => held.length,
    release: async () => {
      isReleased = true;
      await Promise.all(held.map((route) => route.fallback()));
    },
  };
}

/** Navigations of the page's own frame from now on: the test's reload, then any the watchdog makes. */
function countLoads(page: Page): () => number {
  let loads = 0;
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) {
      loads += 1;
    }
  });
  return () => loads;
}

function notesOf(page: Page): string[] {
  const notes: string[] = [];
  page.on('console', (message) => notes.push(message.text()));
  return notes;
}

test.describe('a start stuck under the service worker', () => {
  test.use({ serviceWorkers: 'allow' });
  // Installing the worker waits for a stable app (up to 30 s); the watchdog waits 10 s per stuck start.
  test.setTimeout(90_000);

  test.beforeEach(({ stack }) => requireLocalStack(stack));
  test.afterEach(async ({ page }, testInfo) => attachWorkerState(page, testInfo));

  test('reloads once by itself and the app starts', async ({ page }) => {
    await openInstalled(page, '/overview');
    const main = await evictMainBundle(page);
    const held = await holdMainBundle(page, main);
    const loads = countLoads(page);
    const notes = notesOf(page);
    // The stall clears with the watchdog's reload, as a fresh load would find it gone.
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame() && loads() === 2) {
        void held.release();
      }
    });

    // A held module script holds `load` back too, so only the navigation itself is waited for.
    await page.reload({ waitUntil: 'commit' });

    await expect(page.locator('tc-root[ng-version]')).toHaveCount(1, { timeout: 30_000 });
    expect(held.count(), 'the first start hung on the main bundle').toBe(1);
    expect(loads(), "the test's reload and exactly one by the watchdog").toBe(2);
    expect(notes.filter((note) => note === WATCHDOG_RELOAD)).toHaveLength(1);
    expect(await markOf(page), 'the start spends the mark').toBeNull();
    await expect(page.getByTestId('boot-failed')).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe('/overview');
  });

  test('stuck again after its reload, it shows an error whose reload recovers', async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== 'iphone',
      'the static error has no layout of its own; the phone is the PWA',
    );
    await openInstalled(page, '/overview');
    const main = await evictMainBundle(page);
    const held = await holdMainBundle(page, main);
    const loads = countLoads(page);

    await page.reload({ waitUntil: 'commit' });

    const failed = page.getByTestId('boot-failed');
    await expect(failed).toBeVisible({ timeout: 30_000 });
    await expect(failed).toContainText(ru('shell.screenFailed'));
    expect(loads(), "the test's reload and exactly one by the watchdog").toBe(2);
    expect(await markOf(page)).toBe('/overview');
    await expectAccessible(page, 'the boot error');

    // Let go only once the button's load is under way: let go earlier, the late bundle would start this page itself.
    await Promise.all([
      page.waitForEvent('framenavigated'),
      failed.getByRole('button', { name: ru('ui.error.retry') }).click(),
    ]);
    await held.release();

    await expectAppStarted(page);
    await expect(failed).toHaveCount(0);
    expect(await markOf(page)).toBeNull();
  });
});
