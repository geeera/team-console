import type { Page } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { lineGridsOn, tokenColorOf } from './support/look';
import { seed } from './support/stack';
import { switchToConsoleTracker } from './support/tracker-seed';

/**
 * One look (#1649, ADR 0017): no choice between «Классический» and «Пульт» is left, the page follows the device's
 * theme, a look a device stored before is ignored without an error and its key removed, and the browser
 * chrome takes the page colour of each theme.
 */

const SLUG = 'team-console';
const html = (page: Page) => page.locator('html');

test.beforeAll(async ({ stack }, testInfo) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console']);
  await switchToConsoleTracker(testInfo.workerIndex, SLUG, 'TC');
});

/** `--bg` as a page in `scheme` computes it, read from a scoped probe so the expected colour is never copied here. */
const pageColourOf = (page: Page, scheme: 'light' | 'dark') =>
  page.evaluate((theme) => {
    const probe = document.createElement('div');
    probe.dataset['theme'] = theme;
    document.body.append(probe);
    const colour = getComputedStyle(probe).getPropertyValue('--bg').trim();
    probe.remove();
    return colour;
  }, scheme);

test('Settings offers no look to choose, and the page follows the device theme', async ({ page }) => {
  await page.goto('/settings');
  await expect(page.locator('#tc-main').getByRole('heading').first()).toBeVisible();
  await expect(page.locator('[data-testid^="skin-"]')).toHaveCount(0);
  await expect(html(page)).not.toHaveAttribute('data-skin', /.*/);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(html(page)).toHaveCSS('color-scheme', colorScheme);
    await expect(page.locator('body')).toHaveCSS(
      'background-color',
      await tokenColorOf(page, await pageColourOf(page, colorScheme)),
    );
    await expectAccessible(page, `Settings, ${colorScheme}`);
  }
});

// #1649: what a device stored for the retired look does no harm: under its own key (#1720's `tc.skin.v1`, either old
// look or a broken value) or inside the state of a console from before #1720. The page starts in the one look, says
// no error, keeps the device's other choices, and the old key is gone.
const OLD_LOOKS: readonly (readonly [string, string, string])[] = [
  ['«classic» in its own key', 'tc.skin.v1', 'classic'],
  ['«pult» in its own key', 'tc.skin.v1', 'pult'],
  ['a broken value in its own key', 'tc.skin.v1', '{not a look'],
  [
    'a look inside an older console’s state',
    'tc.state.v1',
    JSON.stringify({
      version: 1,
      activeSlug: null,
      pinned: [],
      collapsed: false,
      projects: {},
      skin: 'classic',
    }),
  ],
];
for (const [name, key, value] of OLD_LOOKS) {
  test(`${name} does no harm: the one look, no error, other choices kept, the key gone`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') {
        errors.push(message.text());
      }
    });
    await page.addInitScript(
      ([oldKey, oldValue]) => {
        if (window.location.protocol.startsWith('http') && sessionStorage.getItem('seeded') === null) {
          sessionStorage.setItem('seeded', '1');
          localStorage.setItem(oldKey, oldValue);
          localStorage.setItem('tc.lang.v1', 'en');
        }
      },
      [key, value] as const,
    );
    await page.emulateMedia({ colorScheme: 'light' });

    await page.goto(`/p/${SLUG}/board`);
    await expect(page.locator('#tc-main').getByRole('heading').first()).toBeVisible();
    await expect(html(page)).not.toHaveAttribute('data-skin', /.*/);
    await expect(html(page)).toHaveAttribute('lang', 'en');
    await expect(page.locator('body')).toHaveCSS(
      'background-color',
      await tokenColorOf(page, await pageColourOf(page, 'light')),
    );
    await expect.poll(() => page.evaluate((oldKey) => localStorage.getItem(oldKey), key)).toBeNull();
    expect(await page.evaluate(() => localStorage.getItem('tc.lang.v1'))).toBe('en');
    expect(errors).toEqual([]);
  });
}

test('no screen draws a line grid behind its text (#1641)', async ({ page }) => {
  const screens = [
    '/settings',
    '/overview',
    '/limits',
    '/analytics',
    ...['chat', 'board', 'goal', 'artifacts', 'run'].map((section) => `/p/${SLUG}/${section}`),
  ];
  for (const screen of screens) {
    await page.goto(screen);
    await expect(page.locator('#tc-main').getByRole('heading').first()).toBeVisible();
    expect(await lineGridsOn(page), screen).toEqual([]);
  }
});

test('the grid check sees a line grid when there is one', async ({ page }) => {
  await page.goto('/settings');
  await expect(page.locator('#tc-main').getByRole('heading').first()).toBeVisible();
  await page.locator('#tc-main').evaluate((main: HTMLElement) => {
    main.style.backgroundImage = 'linear-gradient(90deg, rgb(223, 229, 236) 1px, transparent 1px)';
  });
  expect(await lineGridsOn(page)).toEqual(['main']);
});

test('the browser chrome and the iOS status bar take the page colour of each theme (#1184)', async ({
  page,
}) => {
  const tags = () =>
    page.evaluate(() => {
      const tag = (scheme: string) =>
        document.querySelector<HTMLMetaElement>(
          `meta[name="theme-color"][media="(prefers-color-scheme: ${scheme})"]`,
        )?.content;
      return { light: tag('light'), dark: tag('dark') };
    });

  await page.goto('/settings');
  await expect(page.locator('#tc-main').getByRole('heading').first()).toBeVisible();
  const expected = { light: await pageColourOf(page, 'light'), dark: await pageColourOf(page, 'dark') };
  expect(expected.light).toMatch(/^#[0-9a-f]{6}$/);
  expect(expected.dark).toMatch(/^#[0-9a-f]{6}$/);
  expect(expected.light).not.toBe(expected.dark);
  await expect.poll(tags).toEqual(expected);

  // A reload starts from the markup's colours, which are the same ones, so nothing changes on boot.
  await page.reload();
  await expect.poll(tags).toEqual(expected);
  await expect(page.locator('meta[name="apple-mobile-web-app-status-bar-style"]')).toHaveAttribute(
    'content',
    'default',
  );
});
