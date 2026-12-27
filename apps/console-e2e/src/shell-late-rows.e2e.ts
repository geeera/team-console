import type { Page } from '@playwright/test';
import type { AccountMembershipListDto } from '@shared/contracts';
import { expect, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { rewriteJson } from './support/route-body';
import { seed } from './support/stack';

/**
 * #1689 on the real local stack: rows of the sidebar that wait for a read must not move the links around them, or a
 * press that is under way goes up over another row and is lost. Each read the shell waits for is held back, released
 * in the middle of a press, and the press must still open its page.
 */

test.beforeEach(async ({ stack }, testInfo) => {
  requireLocalStack(stack);
  test.skip(testInfo.project.name !== 'desktop', 'the sidebar is the wide layout’s');
  await seed(stack, ['geeera/team-console']);
});

/** Holds one read of the shell back until the returned function is called. */
async function hold(page: Page, path: string, status?: number): Promise<() => void> {
  let release = (): void => undefined;
  const isReleased = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => url.pathname === `/api/v1/${path}`,
    async (route) => {
      await isReleased;
      await (status === undefined ? route.continue() : route.fulfill({ status, json: {} }));
    },
  );
  return release;
}

const link = (page: Page, href: string) =>
  page.getByRole('navigation', { name: ru('shell.nav') }).locator(`a[href="${href}"]`);

/** The local stack's environment mark makes the brand's line a pixel taller; production has none. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: ru('shell.nav') }).locator('tc-environment-mark tc-chip'),
  ).toBeVisible();
}

async function topsOf(page: Page): Promise<readonly number[]> {
  const tops: number[] = [];
  for (const href of ['/needs-you', '/decisions', '/overview', '/analytics', '/settings']) {
    tops.push(Math.round((await link(page, href).boundingBox())?.y ?? -1));
  }
  return tops;
}

for (const late of ['needs-you', 'notices', 'accounts'] as const) {
  test(`an owner’s press is not lost when ${late} answers in the middle of it`, async ({ page }) => {
    if (late === 'accounts') {
      // The stop row keeps its place only where the device has seen it: the first visit teaches it.
      await page.goto('/overview');
      await expect(page.getByTestId('sidebar-stop')).toBeVisible();
    }
    const release = await hold(page, late);
    await page.goto('/overview');
    await settled(page);
    const before = await topsOf(page);

    await link(page, '/decisions').hover();
    await page.mouse.down();
    const answered = page.waitForResponse((answer) => new URL(answer.url()).pathname === `/api/v1/${late}`);
    release();
    await answered;
    if (late === 'notices') {
      await expect(page.getByTestId('sidebar-limits')).toBeVisible();
    }
    expect(await topsOf(page)).toEqual(before);
    await page.mouse.up();
    await expect(page).toHaveURL(/\/decisions$/);
  });
}

test('someone who owns no account loses no press either, and sees no gap from the next screen on', async ({
  page,
}) => {
  const release = await hold(page, 'notices', 403);
  await page.goto('/overview');
  await settled(page);
  const before = await topsOf(page);
  await link(page, '/decisions').hover();
  await page.mouse.down();
  const answered = page.waitForResponse((answer) => new URL(answer.url()).pathname === '/api/v1/notices');
  release();
  await answered;
  expect(await topsOf(page)).toEqual(before);
  await page.mouse.up();
  await expect(page).toHaveURL(/\/decisions$/);

  // One reading for both: the rows stand evenly, so nothing is kept between the first two.
  const gap = async (): Promise<number> => {
    const [needsYou = 0, decisions = 0, overview = 0] = await topsOf(page);
    return Math.abs(decisions - needsYou - (overview - decisions));
  };
  await expect.poll(gap).toBeLessThanOrEqual(1);
  await page.reload();
  await settled(page);
  expect(await gap()).toBeLessThanOrEqual(1);
});

test('nothing is kept under «Настройки» while «Остановить всё» is not offered', async ({ page }) => {
  await page.route(
    (url) => url.pathname === '/api/v1/accounts',
    (route) => rewriteJson<AccountMembershipListDto>(route, (body) => ({ ...body, isStopOffered: false })),
  );
  const answered = page.waitForResponse((answer) => new URL(answer.url()).pathname === '/api/v1/accounts');
  await page.goto('/overview');
  await settled(page);
  await answered;
  const sidebar = page.getByRole('navigation', { name: ru('shell.nav') });
  const spaceBelow = await sidebar.evaluate((nav) => {
    const last = nav.querySelector('a[href="/settings"]');
    const inner = nav.getBoundingClientRect().bottom - parseFloat(getComputedStyle(nav).paddingBottom);
    return last === null ? Infinity : inner - last.getBoundingClientRect().bottom;
  });
  expect(spaceBelow).toBeLessThanOrEqual(1);
});
