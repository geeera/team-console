import type { Page, Route } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { fetchRoute, forwarded } from './support/route-body';
import { seed } from './support/stack';

/**
 * The error state of a screen whose chunk did not load (#1316) keeps the address the owner asked for (#1525): the
 * router put back its last good URL — `/` on a first load — so a manual refresh left that screen.
 */

/** Only the project space's chunk defines its section pages; the routes merely import it. */
const PROJECT_SPACE_DEFINITION = /selectors:\s*\[\s*\[\s*["'`]tc-questions-section-page["'`]/;
const RELOAD_MARK_KEY = 'tc.chunk-reload.v1';

const reloadMarkOf = (page: Page): Promise<string | null> =>
  page.evaluate((key) => sessionStorage.getItem(key), RELOAD_MARK_KEY);

/** Cuts off the project space's chunk while `isFailing()` holds; every other script passes. */
async function failProjectSpace(page: Page, isFailing: () => boolean): Promise<string[]> {
  const cutOff: string[] = [];
  await page.route(/\.js(\?.*)?$/, async (route: Route) => {
    const fetched = await fetchRoute(route);
    if (isFailing() && PROJECT_SPACE_DEFINITION.test(fetched.text())) {
      cutOff.push(route.request().url());
      await route.abort('aborted');
      return;
    }
    await route.fulfill(forwarded(fetched));
  });
  return cutOff;
}

test.beforeAll(async ({ stack }) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console']);
});

test('a deep link whose screen did not load keeps its path, query and fragment, and a refresh opens it', async ({
  page,
}) => {
  const deepLink = '/p/team-console/questions?x=1#2';
  let isFailing = true;
  const cutOff = await failProjectSpace(page, () => isFailing);

  await page.goto(deepLink);
  const main = page.locator('#tc-main');
  const failed = main.getByText(ru('shell.screenFailed'));

  await expect(failed).toBeVisible({ timeout: 20_000 });
  expect(cutOff, 'the first load and exactly one automatic reload').toHaveLength(2);
  expect(await reloadMarkOf(page), 'the reload mark is spent').toBe(deepLink);
  await expect(page).toHaveURL((url) => `${url.pathname}${url.search}${url.hash}` === deepLink);
  await expectAccessible(page, 'the screen error state at a deep link');

  // The chunk is served again: the browser's own refresh retries the address bar's URL.
  isFailing = false;
  await page.reload();

  await expect(page.locator('tc-questions-section-page')).toBeVisible({ timeout: 20_000 });
  await expect(failed).toHaveCount(0);
  await expect(page).toHaveURL((url) => `${url.pathname}${url.search}${url.hash}` === deepLink);
  expect(await reloadMarkOf(page)).toBeNull();
});

test('a screen opened in the app that did not load shows its address, and Back returns to the screen left', async ({
  page,
}) => {
  let isFailing = false;
  const cutOff = await failProjectSpace(page, () => isFailing);

  await page.goto('/overview');
  const tile = page.locator('[data-testid="overview-row"][data-project="team-console"]');
  await expect(tile).toBeVisible({ timeout: 20_000 });
  const entriesBefore = await page.evaluate(() => history.length);

  isFailing = true;
  await tile.click();

  const failed = page.locator('#tc-main').getByText(ru('shell.screenFailed'));
  await expect(failed).toBeVisible({ timeout: 20_000 });
  expect(cutOff, 'the in-app load and exactly one automatic reload').toHaveLength(2);
  await expect(page).toHaveURL(
    (url) => `${url.pathname}${url.search}${url.hash}` === '/p/team-console/board',
  );
  expect(await page.evaluate(() => history.length), 'one entry, the screen asked for').toBe(
    entriesBefore + 1,
  );
  await expectAccessible(page, 'the screen error state after an in-app navigation');

  isFailing = false;
  await page.goBack();

  await expect(page).toHaveURL((url) => url.pathname === '/overview');
  await expect(page.locator('tc-overview-page')).toBeVisible({ timeout: 20_000 });
  await expect(failed).toHaveCount(0);
});
