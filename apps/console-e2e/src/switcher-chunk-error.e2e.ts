import type { Route } from '@playwright/test';
import { expect, test } from './support/fixtures';
import { ru } from './support/i18n';
import { fetchRoute, forwarded } from './support/route-body';

/**
 * The sidebar switcher is its own chunk (#1213). One gone after a deploy (#1292) must not leave the sidebar on its
 * loading row: it says the projects did not load and offers a reload, which picks up the deployed chunks. Read-only:
 * it runs against any target.
 */

test.skip(({ isMobile }) => isMobile, 'the sidebar is the wide layout');

/** Only the switcher's chunk defines its component; the shell's own template merely names the element. */
const SWITCHER_DEFINITION = /selectors:\s*\[\s*\[\s*["'`]tc-project-switcher["'`]/;

test('a missing switcher chunk offers a reload, and the reload brings the switcher back', async ({
  page,
}) => {
  const blocked: string[] = [];
  await page.route(/\.js(\?.*)?$/, async (route: Route) => {
    const fetched = await fetchRoute(route);
    const body = fetched.text();
    if (SWITCHER_DEFINITION.test(body)) {
      blocked.push(route.request().url());
      await route.abort('failed');
      return;
    }
    await route.fulfill(forwarded(fetched));
  });

  await page.goto('/overview');
  const sidebar = page.getByRole('navigation', { name: ru('shell.nav') });
  const reload = sidebar.getByRole('button', { name: ru('ui.error.retry') });

  await expect(sidebar.getByText(ru('shell.loadFailed'))).toBeVisible();
  expect(blocked).toHaveLength(1);
  await expect(sidebar.getByText(ru('shell.loading'))).toBeHidden();

  // The deploy's chunks are back; requests still in the handler are dropped with the page the reload replaces.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await Promise.all([page.waitForEvent('load'), reload.click()]);

  await expect(sidebar.getByText(ru('shell.loadFailed'))).toBeHidden();
  await expect(reload).toBeHidden();
});
