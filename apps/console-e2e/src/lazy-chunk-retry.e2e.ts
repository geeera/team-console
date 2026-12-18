import type { Locator, Page, Route } from '@playwright/test';
import { seedConsoleProjects } from './support/console-project';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { press } from './support/press';
import { fetchRoute, forwarded } from './support/route-body';

/**
 * A control's lazy chunk that did not load (#1519): the phone top bar's «Ещё» menu and its project switch load their
 * code on the first press. Chromium keeps a failed `import()` for the page's whole life, so pressing again never
 * worked: the failure now goes to the shell's chunk recovery, which loads the screen afresh once, and the next press
 * opens the menu or the sheet. A chunk that still does not load on the fresh page loads it afresh again on the next
 * press: never an automatic loop, never a dead button.
 */

const SLUG = 'team-console';
const CHUNK_RELOAD_MARK_KEY = 'tc.chunk-reload.v1';

test.skip(({ isMobile }) => !isMobile, 'the phone top bar carries «Ещё» and the project switch');

test.beforeAll(async ({ stack }, info) => {
  requireLocalStack(stack);
  await seedConsoleProjects(stack, info.workerIndex);
});

interface Control {
  readonly name: string;
  /** Only this control's chunk carries it; the shell merely imports the chunk. */
  readonly definition: RegExp;
  readonly button: (page: Page) => Locator;
  readonly opened: (page: Page) => Locator;
}

const CONTROLS: readonly Control[] = [
  {
    name: '«Ещё»',
    // The folded-action menu's own copy keys: nothing else in the app names them.
    definition: /["'`]ui\.actionBusy["'`]/,
    button: (page) => page.locator('header.shell__bar').getByTestId('action-bar-more'),
    opened: (page) => page.getByRole('menu', { name: ru('ui.moreActions') }),
  },
  {
    name: 'the project switch',
    definition: /selectors:\s*\[\s*\[\s*["'`]tc-projects-sheet["'`]/,
    button: (page) => page.locator('header.shell__bar .shell__switch'),
    opened: (page) => page.locator('tc-projects-sheet'),
  },
];

/** Aborts the chunk that matches `definition` `times` times, then lets it through; answers the URLs it aborted. */
async function failChunk(page: Page, definition: RegExp, times: number): Promise<string[]> {
  const aborted: string[] = [];
  await page.route(/\.js(\?.*)?$/, async (route: Route) => {
    const fetched = await fetchRoute(route);
    if (aborted.length < times && definition.test(fetched.text())) {
      aborted.push(route.request().url());
      await route.abort('failed');
      return;
    }
    await route.fulfill(forwarded(fetched));
  });
  return aborted;
}

const reloadMarkOf = (page: Page): Promise<string | null> =>
  page.evaluate((key) => sessionStorage.getItem(key), CHUNK_RELOAD_MARK_KEY);

for (const width of [320, 390]) {
  for (const control of CONTROLS) {
    test(`at ${String(width)}, ${control.name} whose chunk failed loads the screen afresh, and the next press opens it`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 700 });
      const aborted = await failChunk(page, control.definition, 1);
      await page.goto(`/p/${SLUG}/board`);
      const button = control.button(page);
      await expect(button).toBeVisible();

      // The failed import loads the same screen once more as a full page.
      await Promise.all([page.waitForEvent('load'), press(button)]);
      expect(aborted, 'the control’s chunk was cut off once').toHaveLength(1);
      await expect(page).toHaveURL(new RegExp(`/p/${SLUG}/board$`));
      // The reloaded screen opened, so the tab's reload mark is spent and the error state never shows.
      await expect.poll(() => reloadMarkOf(page)).toBeNull();
      await expect(page.getByTestId('screen-reload')).toBeHidden();

      await expect(button).toBeVisible();
      await press(button);
      await expect(control.opened(page)).toBeVisible();
      await expectAccessible(page, `${control.name} after the recovery at ${String(width)}`);
    });
  }
}

// The push tap's address (#1519 rework): `assign` of the page's own address with a fragment only scrolls to it, so the
// recovery reloads such a page instead, and the address, fragment included, survives the reload.
for (const control of CONTROLS) {
  test(`on a #n address, ${control.name} whose chunk failed reloads the same address, and the next press opens it`, async ({
    page,
  }) => {
    const address = `/p/${SLUG}/questions#1`;
    const aborted = await failChunk(page, control.definition, 1);
    await page.goto(address);
    const button = control.button(page);
    await expect(button).toBeVisible();

    await Promise.all([page.waitForEvent('load'), press(button)]);
    expect(aborted, 'the control’s chunk was cut off once').toHaveLength(1);
    await expect(page).toHaveURL(new RegExp(`${address}$`));
    await expect.poll(() => reloadMarkOf(page)).toBeNull();
    await expect(page.getByTestId('screen-reload')).toBeHidden();

    await expect(button).toBeVisible();
    await press(button);
    await expect(control.opened(page)).toBeVisible();
    await expectAccessible(page, `${control.name} after the recovery on ${address}`);
  });
}

test('a control chunk that fails on the fresh page too loads it afresh again on the next press, and only then', async ({
  page,
}) => {
  const [more] = CONTROLS;
  if (more === undefined) {
    throw new Error('no control to press');
  }
  const aborted = await failChunk(page, more.definition, 2);
  await page.goto(`/p/${SLUG}/board`);
  const button = more.button(page);
  await expect(button).toBeVisible();
  await Promise.all([page.waitForEvent('load'), press(button)]);
  // The reloaded screen opened and cleared the tab's mark: no reload waits on anything but a press.
  await expect(button).toBeVisible();
  await expect.poll(() => reloadMarkOf(page)).toBeNull();

  await Promise.all([page.waitForEvent('load'), press(button)]);
  expect(aborted).toHaveLength(2);
  await expect(page.getByTestId('screen-reload')).toBeHidden();
  await expect(button).toBeVisible();

  await press(button);
  await expect(more.opened(page)).toBeVisible();
  await expectAccessible(page, '«Ещё» after two failed loads of its chunk');
});
