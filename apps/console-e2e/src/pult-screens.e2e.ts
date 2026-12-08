import type { Page, Route } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { enrolRunner } from './support/runner';
import { turnOnPult } from './support/skin';
import { apiClient, seed } from './support/stack';

/**
 * The screens that adopt «Пульт» (#1182, #1160 M5): All projects, the board's team line, Needs you and the expired
 * session. With the skin on they show the signature (the hero monitor, hue dots, the ink «Принято», the framed
 * panel) and pass axe in both schemes; with Paper Desk the same pages show none of it. Desktop and iPhone.
 */

const SLUG = 'team-console';
const ISSUE = 90002;
const html = (page: Page) => page.locator('html');

/** Paper Desk chosen in Settings, so the check holds whatever the default skin is (#1253). */
async function choosePaper(page: Page): Promise<void> {
  await page.goto('/settings');
  await page.getByTestId('skin-classic').getByRole('radio').check();
  await expect(html(page)).not.toHaveAttribute('data-skin', /.*/);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ stack }) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console']);
  const api = await apiClient(stack);
  try {
    // The board's team line sits with the jobs, which a project shows once a runner may serve it.
    await enrolRunner(api, SLUG);
  } finally {
    await api.dispose();
  }
});

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`«Пульт», ${colorScheme}`, () => {
    test.use({ colorScheme });

    test('All projects: the hero monitor over the tiles, each tile with its hue dot', async ({ page }) => {
      await page.goto('/overview');
      await turnOnPult(page);
      const hero = page.getByTestId('overview-hero');
      await expect(hero).toBeVisible();
      await expect(hero).toHaveClass(/tc-night/);
      await expect(hero.getByRole('heading', { name: ru('overview.hero.title') })).toBeVisible();
      for (const stat of ['hero-running', 'hero-waiting', 'hero-shipped']) {
        await expect(hero.getByTestId(stat)).toBeVisible();
      }
      const tile = page.locator(`[data-card-slug="${SLUG}"]`);
      await expect(tile.getByTestId('hue')).toBeVisible();
      await expectAccessible(page, `All projects in «Пульт» (${colorScheme})`);
    });

    test('Board: the team line is a monitor leading to «Команда»; ids in the mono face', async ({ page }) => {
      await page.goto(`/p/${SLUG}/board?tab=runs`);
      await turnOnPult(page);
      const line = page.getByTestId('runs').getByTestId('run-board-line');
      await expect(line).toBeVisible();
      await expect(line).toHaveCSS('border-top-style', 'solid');
      await expect(line.getByTestId('run-open')).toBeVisible();
      await expectAccessible(page, `Board runs in «Пульт» (${colorScheme})`);

      await page.goto(`/p/${SLUG}/board`);
      const number = page.locator('.sprint-item__number:visible').first();
      await expect(number).toBeVisible();
      expect(await number.evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/Source Code Pro/);
      await expectAccessible(page, `Board in «Пульт» (${colorScheme})`);
    });

    test('Needs you: the count in a monitor line; an answered item is stamped «Принято», not dimmed', async ({
      page,
    }) => {
      await page.goto('/needs-you');
      await turnOnPult(page);
      const lead = page.getByTestId('lead');
      await expect(lead).toBeVisible();
      await expect(lead).toHaveCSS('border-top-style', 'solid');
      await expectAccessible(page, `Needs you in «Пульт» (${colorScheme})`);

      const row = page.locator(`li[data-number="${ISSUE}"]`);
      await expect(row).toBeVisible();
      await row.locator('[data-command="approve"]').click();
      const receipt = row.locator('tc-receipt');
      await expect(receipt).toBeVisible();
      await expect(receipt.getByTestId('receipt-seal')).toHaveText(ru('questions.accepted'));
      const colours = await receipt.evaluate((el) => {
        const root = getComputedStyle(document.documentElement);
        const probe = document.createElement('span');
        probe.style.color = root.getPropertyValue('--text').trim();
        document.body.append(probe);
        const text = getComputedStyle(probe).color;
        probe.remove();
        return { receipt: getComputedStyle(el).color, text };
      });
      expect(colours.receipt).toBe(colours.text);
      await expectAccessible(page, `Needs you with a «Принято» receipt (${colorScheme})`);
    });

    test('the expired session: a centred panel on the grid', async ({ page }) => {
      await page.goto('/settings');
      await turnOnPult(page);
      await page.route('**/api/**', (route: Route) =>
        route.fulfill({
          status: 302,
          headers: { Location: 'https://geeera.cloudflareaccess.com/cdn-cgi/access/login/x' },
        }),
      );
      await page.goto('/overview');
      const screen = page.getByTestId('session-expired');
      await expect(screen.getByRole('alert')).toBeVisible();
      // Not the Monitor: this eager screen keeps it out of the initial bundle (#1260).
      await expect(screen.locator('[tc-monitor]')).toHaveCount(0);
      await expect(screen.getByTestId('session-expired-panel')).toHaveCSS('border-top-style', 'solid');
      await expect
        .poll(() => screen.evaluate((main) => getComputedStyle(main, '::before').backgroundImage))
        .toContain('linear-gradient');
      await expectAccessible(page, `Session expired in «Пульт» (${colorScheme})`);
    });
  });
}

test('Paper Desk shows none of it', async ({ page }) => {
  await choosePaper(page);
  await page.goto('/overview');
  await expect(page.locator(`[data-card-slug="${SLUG}"]`)).toBeVisible();
  await expect(page.getByTestId('overview-hero')).toBeHidden();
  for (const dot of await page.getByTestId('hue').all()) {
    await expect(dot).toBeHidden();
  }

  await page.goto('/needs-you');
  const lead = page.getByTestId('lead');
  await expect(lead).toBeVisible();
  await expect(lead).toHaveCSS('border-top-style', 'none');
  await expect(lead).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

  await page.route('**/api/**', (route: Route) =>
    route.fulfill({
      status: 302,
      headers: { Location: 'https://geeera.cloudflareaccess.com/cdn-cgi/access/login/x' },
    }),
  );
  await page.goto('/overview');
  const panel = page.getByTestId('session-expired-panel');
  await expect(panel.getByRole('alert')).toBeVisible();
  await expect(panel).toHaveCSS('border-top-style', 'none');
  await expectAccessible(page, 'Session expired in Paper Desk');
});
