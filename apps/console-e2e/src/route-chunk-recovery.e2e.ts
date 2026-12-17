import type { Page, Route } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import {
  attachWorkerState,
  BUILD_MARKER,
  expectAppStarted,
  leaveAndReturn,
  openInstalled,
  routeDeploys,
  writeNextBuild,
} from './support/service-worker';
import { fetchRoute, forwarded } from './support/route-body';

/**
 * A screen whose lazy chunk does not load (#1316) — seen right after an installed PWA switched to a new build, when
 * the route chunk's import was cut off — must not leave `<main>` blank: the app loads the screen once more, and if
 * that fails too it says so and offers a reload instead of reloading in a loop.
 */

/** Only the overview page's chunk defines its component; the routes merely import it. */
const OVERVIEW_DEFINITION = /selectors:\s*\[\s*\[\s*["'`]tc-overview-page["'`]/;
const RELOAD_MARK_KEY = 'tc.chunk-reload.v1';

const reloadMarkOf = (page: Page): Promise<string | null> =>
  page.evaluate((key) => sessionStorage.getItem(key), RELOAD_MARK_KEY);

test.describe('after an update', () => {
  test.use({ serviceWorkers: 'allow' });
  // Installing the worker waits for a stable app (up to 30 s) before a version can even be found.
  test.setTimeout(90_000);

  test.afterEach(async ({ page }, testInfo) => attachWorkerState(page, testInfo));

  test('a screen chunk cut off on the new build loads again by itself, once', async ({
    page,
    context,
    stack,
  }, testInfo) => {
    requireLocalStack(stack);
    const nextBuild = writeNextBuild(`worker-${testInfo.workerIndex}-chunk`);
    const deploys = await routeDeploys(context, new URL(stack.baseURL).origin, nextBuild);
    const overviewChunk = readdirSync(nextBuild).find(
      (file) =>
        /^chunk-next-[^/]+\.js$/.test(file) &&
        OVERVIEW_DEFINITION.test(readFileSync(join(nextBuild, file), 'utf8')),
    );
    expect(overviewChunk, "build B's overview chunk").toBeDefined();

    await openInstalled(page, '/overview');
    deploys.deployNext();
    await leaveAndReturn(page);
    await expect(page.locator(`meta[name="${BUILD_MARKER}"]`)).toHaveAttribute('content', 'B', {
      timeout: 20_000,
    });
    await expectAppStarted(page);

    // Build B's overview chunk is not in the worker's cache, and its one network fetch is cut off: the next load of
    // the screen fails its import the way #1316's traces show.
    const evicted = await page.evaluate(async (pathname) => {
      let count = 0;
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) {
          if (new URL(request.url).pathname === pathname) {
            await cache.delete(request);
            count += 1;
          }
        }
      }
      return count;
    }, `/${overviewChunk}`);
    expect(evicted).toBeGreaterThan(0);
    const cutOff: string[] = [];
    // Registered after `routeDeploys`, so it runs first (last-registered-first) and hands every other request on.
    await context.route(
      (url) => url.pathname === `/${overviewChunk}`,
      async (route: Route) => {
        if (cutOff.length === 0) {
          cutOff.push(route.request().url());
          await route.abort('aborted');
          return;
        }
        await route.fallback();
      },
    );
    const notes: string[] = [];
    page.on('console', (message) => notes.push(message.text()));

    await page.reload();

    await expect(page.locator('tc-overview-page')).toBeVisible({ timeout: 20_000 });
    expect(cutOff).toHaveLength(1);
    expect(
      notes.filter((note) => note.startsWith('[chunks] a screen did not load; loading it once more')),
    ).toHaveLength(1);
    expect(new URL(page.url()).pathname).toBe('/overview');
    await expect(page.getByText(ru('shell.screenFailed'))).toHaveCount(0);
    expect(await reloadMarkOf(page), 'the opened screen spends the mark').toBeNull();
    await expectAccessible(page, 'the overview after the chunk reload');
  });
});

test('a screen chunk that keeps failing shows an error state after one reload, and its reload recovers', async ({
  page,
}) => {
  const cutOff: string[] = [];
  await page.route(/\.js(\?.*)?$/, async (route: Route) => {
    const fetched = await fetchRoute(route);
    const body = fetched.text();
    if (OVERVIEW_DEFINITION.test(body)) {
      cutOff.push(route.request().url());
      await route.abort('aborted');
      return;
    }
    await route.fulfill(forwarded(fetched));
  });

  await page.goto('/overview');
  const main = page.locator('#tc-main');
  const failed = main.getByText(ru('shell.screenFailed'));

  await expect(failed).toBeVisible({ timeout: 20_000 });
  expect(cutOff, 'the first load and exactly one automatic reload').toHaveLength(2);
  expect(await reloadMarkOf(page)).toBe('/overview');
  await expectAccessible(page, 'the screen error state');

  // The chunk is served again; requests still in the handler are dropped with the page the reload replaces.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await Promise.all([
    page.waitForEvent('load'),
    main.getByRole('button', { name: ru('ui.error.retry') }).click(),
  ]);

  await expect(page.locator('tc-overview-page')).toBeVisible();
  await expect(failed).toHaveCount(0);
  expect(await reloadMarkOf(page)).toBeNull();
});
