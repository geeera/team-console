import type { Page } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { lineGridsOn } from './support/skin';
import { seed } from './support/stack';
import { switchToConsoleTracker } from './support/tracker-seed';

/**
 * The «Вид» setting (#1179, #1160 M2): the skin is chosen per device in Settings › App, settles on <html> as
 * `data-skin` before the first paint, survives a reload, and reaches portalled sheets. «Пульт» is the default for a
 * device with no saved choice (#1253); a saved Paper Desk is kept. Nothing is sent to the Worker.
 */

const SLUG = 'team-console';
const html = (page: Page) => page.locator('html');
const choice = (page: Page, skin: 'classic' | 'pult') => page.getByTestId(`skin-${skin}`).getByRole('radio');

test.beforeAll(async ({ stack }, testInfo) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console']);
  await switchToConsoleTracker(testInfo.workerIndex, SLUG, 'TC');
});

/** The device's stored UI state, or null when it has none. */
const storedState = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('tc.state.v1') ?? 'null') as { skin?: string } | null);

test('a device with no saved choice opens in «Пульт», theme-color included (#1253)', async ({ page }) => {
  await page.goto('/settings');
  await expect(page.getByRole('group', { name: ru('settings.skin.choose') })).toBeVisible();
  await expect(html(page)).toHaveAttribute('data-skin', 'pult');
  await expect(choice(page, 'pult')).toBeChecked();
  expect((await storedState(page))?.skin, 'the default is not written as a choice').toBeUndefined();

  const colours = await page.evaluate(() => {
    const read = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    const tag = (scheme: string) =>
      document.querySelector<HTMLMetaElement>(
        `meta[name="theme-color"][media="(prefers-color-scheme: ${scheme})"]`,
      )?.content;
    return { tags: [tag('light'), tag('dark')], pult: [read('--pult-day-bg'), read('--night-bg')] };
  });
  expect(colours.tags).toEqual(colours.pult);
  await expectAccessible(page, 'Settings in the default «Пульт»');

  // A device that stored other UI state before #1253 but never chose a skin follows the default too.
  await page.evaluate(() =>
    localStorage.setItem(
      'tc.state.v1',
      JSON.stringify({ version: 1, activeSlug: 'team-console', pinned: [], collapsed: true, projects: {} }),
    ),
  );
  await page.reload();
  await expect(html(page)).toHaveAttribute('data-skin', 'pult');
  await expect(choice(page, 'pult')).toBeChecked();
});

test('a saved Paper Desk is kept and applied before the first paint; switching back saves «Пульт»', async ({
  page,
}) => {
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET' && request.url().includes('/api/')) {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });

  await page.goto('/settings');
  await choice(page, 'classic').check();
  await expect(html(page)).not.toHaveAttribute('data-skin', /.*/);
  expect((await storedState(page))?.skin).toBe('classic');
  await expectAccessible(page, 'Settings with Paper Desk');

  // Records whether the markup's «Пульт» was taken off while the parser was still in <head>, before <body> existed.
  await page.addInitScript(() => {
    const original = Element.prototype.removeAttribute;
    Element.prototype.removeAttribute = function (name: string): void {
      if (name === 'data-skin' && this === document.documentElement) {
        const state = window as unknown as { skinRemovedInHead?: boolean };
        // Only the first call counts: the app's own applier runs again later, with <body> in place.
        state.skinRemovedInHead ??= document.body === null;
      }
      original.call(this, name);
    };
  });
  await page.reload();
  await expect(html(page)).not.toHaveAttribute('data-skin', /.*/);
  expect(
    await page.evaluate(() => (window as unknown as { skinRemovedInHead?: boolean }).skinRemovedInHead),
  ).toBe(true);
  await expect(choice(page, 'classic')).toBeChecked();

  await choice(page, 'pult').check();
  await expect(html(page)).toHaveAttribute('data-skin', 'pult');
  expect((await storedState(page))?.skin, 'an explicit «Пульт» is stored like any choice').toBe('pult');
  await page.reload();
  await expect(html(page)).toHaveAttribute('data-skin', 'pult');
  await expect(choice(page, 'pult')).toBeChecked();

  expect(writes, 'the skin is device-local and never sent to the Worker').toEqual([]);
});

test('a sheet portalled under <body> follows the skin', async ({ page }, testInfo) => {
  await page.goto('/settings');
  await expect(html(page)).toHaveAttribute('data-skin', 'pult');

  // The default holds on the next page too, so it starts in «Пульт».
  await page.goto(`/p/${SLUG}/board`);
  // The token layer is #1178; a probe remaps one token on the same selector it will use, so the sheet's colour proves
  // the attribute reaches the overlay.
  await page.addStyleTag({ content: `html[data-skin='pult'] { --surface: rgb(1, 2, 3); }` });

  const entry = page.getByTestId('new-task-open');
  await expect(entry).toBeVisible();
  if (testInfo.project.name !== 'desktop') {
    await entry.click();
  } else {
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('t');
  }
  const sheet = page.getByRole('dialog', { name: new RegExp(ru('quickTask.title')) });
  await expect(sheet).toBeVisible();
  await expect(sheet).toHaveCSS('background-color', 'rgb(1, 2, 3)');
});

test('no screen draws a line grid behind its text, in either look (#1641)', async ({ page }) => {
  const screens = [
    '/settings',
    '/overview',
    '/limits',
    '/analytics',
    ...['chat', 'board', 'goal', 'artifacts', 'run'].map((section) => `/p/${SLUG}/${section}`),
  ];
  for (const skin of ['classic', 'pult'] as const) {
    await page.goto('/settings');
    await choice(page, skin).check();
    for (const screen of screens) {
      await page.goto(screen);
      await expect(page.locator('#tc-main').getByRole('heading').first()).toBeVisible();
      expect(await lineGridsOn(page), `${screen}, ${skin}`).toEqual([]);
    }
  }
});

test('the grid check sees a line grid when there is one', async ({ page }) => {
  await page.goto('/settings');
  await expect(choice(page, 'pult')).toBeVisible();
  await page.locator('#tc-main').evaluate((main: HTMLElement) => {
    main.style.backgroundImage = 'linear-gradient(90deg, rgb(223, 229, 236) 1px, transparent 1px)';
  });
  expect(await lineGridsOn(page)).toEqual(['main']);
});

test('the browser chrome and the iOS status bar take the skin’s page colour per scheme (#1184)', async ({
  page,
}) => {
  // Both tags at once, read against the live token sheet: the expected colours are never copied into the test.
  const themeColors = () =>
    page.evaluate(() => {
      const read = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      const tag = (scheme: string) =>
        document.querySelector<HTMLMetaElement>(
          `meta[name="theme-color"][media="(prefers-color-scheme: ${scheme})"]`,
        )?.content;
      return {
        light: tag('light'),
        dark: tag('dark'),
        pult: { light: read('--pult-day-bg'), dark: read('--night-bg') },
      };
    });

  await page.goto('/settings');
  await choice(page, 'classic').check();
  await expect(html(page)).not.toHaveAttribute('data-skin', /.*/);
  const classic = await themeColors();
  expect(classic.light).toMatch(/^#[0-9a-f]{6}$/);
  expect(classic.dark).toMatch(/^#[0-9a-f]{6}$/);

  await choice(page, 'pult').check();
  await expect.poll(async () => (await themeColors()).dark).not.toBe(classic.dark);
  const pult = await themeColors();
  expect([pult.light, pult.dark]).toEqual([pult.pult.light, pult.pult.dark]);

  // A reload starts in «Пульт» from the markup; the app brings the tags in step on boot.
  await page.reload();
  await expect.poll(async () => (await themeColors()).dark).toBe(pult.pult.dark);
  await expect(page.locator('meta[name="apple-mobile-web-app-status-bar-style"]')).toHaveAttribute(
    'content',
    'default',
  );

  await choice(page, 'classic').check();
  await expect.poll(themeColors).toMatchObject({ light: classic.light, dark: classic.dark });
});
