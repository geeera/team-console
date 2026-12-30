import type { Page } from '@playwright/test';
import type { AccountMembershipListDto } from '@shared/contracts';
import { expect, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { holdRead, rewriteJson } from './support/route-body';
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

const link = (page: Page, href: string) =>
  page.getByRole('navigation', { name: ru('shell.nav') }).locator(`a[href="${href}"]`);

/** The local stack's environment mark makes the brand's line a pixel taller; production has none. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: ru('shell.nav') }).locator('tc-environment-mark tc-chip'),
  ).toBeVisible();
}

/** The stop row has come in: on a first visit nothing keeps its place, and it may do so before the pointer is on a row. */
async function stopRowShown(page: Page): Promise<void> {
  await expect(page.getByTestId('sidebar-stop')).toBeVisible();
}

async function topsOf(page: Page): Promise<readonly number[]> {
  const tops: number[] = [];
  for (const href of ['/needs-you', '/decisions', '/overview', '/analytics', '/settings']) {
    tops.push(Math.round((await link(page, href).boundingBox())?.y ?? -1));
  }
  return tops;
}

/** How unevenly the first three rows stand: one reading for both, so a place kept between them shows. */
async function gapOf(page: Page): Promise<number> {
  const [needsYou = 0, decisions = 0, overview = 0] = await topsOf(page);
  return Math.abs(decisions - needsYou - (overview - decisions));
}

for (const late of ['needs-you', 'notices', 'accounts'] as const) {
  test(`an owner’s press is not lost when ${late} answers in the middle of it`, async ({ page }) => {
    if (late === 'accounts') {
      // The stop row keeps its place only where the device has seen it: the first visit teaches it.
      await page.goto('/overview');
      await stopRowShown(page);
    }
    const release = await holdRead(page, late);
    await page.goto('/overview');
    await settled(page);
    if (late !== 'accounts') {
      await stopRowShown(page);
    }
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

test('on a first visit the stop row waits for the press to end: no place was kept for it', async ({
  page,
}) => {
  const release = await holdRead(page, 'accounts');
  await page.goto('/overview');
  await settled(page);
  await expect(page.getByTestId('sidebar-limits')).toBeVisible();
  const before = await topsOf(page);

  await link(page, '/decisions').hover();
  await page.mouse.down();
  const remembered = page.waitForFunction(() =>
    Object.values(localStorage).some((stored) => String(stored).includes('"showsStop":true')),
  );
  release();
  // The device remembers the row after the shell was offered it, so the row had its chance to come in.
  await remembered;
  expect(await topsOf(page)).toEqual(before);
  await page.mouse.up();
  await expect(page).toHaveURL(/\/decisions$/);

  await page.mouse.move(700, 400);
  await stopRowShown(page);
});

test('someone who owns no account loses no press either, and sees no gap once the pointer is gone', async ({
  page,
}) => {
  const release = await holdRead(page, 'notices', 403);
  await page.goto('/overview');
  await settled(page);
  await stopRowShown(page);
  const before = await topsOf(page);
  await link(page, '/decisions').hover();
  await page.mouse.down();
  const answered = page.waitForResponse((answer) => new URL(answer.url()).pathname === '/api/v1/notices');
  release();
  await answered;
  expect(await topsOf(page)).toEqual(before);
  await page.mouse.up();
  await expect(page).toHaveURL(/\/decisions$/);

  await page.mouse.move(700, 400);
  await expect.poll(() => gapOf(page)).toBeLessThanOrEqual(1);
  await page.reload();
  await settled(page);
  expect(await gapOf(page)).toBeLessThanOrEqual(1);
});

test('the empty places close by themselves for someone who owns no account', async ({ page }) => {
  const release = await holdRead(page, 'notices', 403);
  await page.goto('/overview');
  await settled(page);
  expect(await gapOf(page)).toBeGreaterThan(1);
  release();
  await expect.poll(() => gapOf(page)).toBeLessThanOrEqual(1);
});

test('a pointer that rests on no row does not keep the empty places open', async ({ page }) => {
  const release = await holdRead(page, 'notices', 403);
  await page.goto('/overview');
  await settled(page);
  // The page's corner is the sidebar's own, beside every row.
  await page.mouse.move(0, 0);
  expect(await gapOf(page)).toBeGreaterThan(1);
  release();
  await expect.poll(() => gapOf(page)).toBeLessThanOrEqual(1);
});

test('the empty places do not stay when the read fails, also after a navigation', async ({ page }) => {
  const release = await holdRead(page, 'notices', 503);
  await page.goto('/overview');
  await settled(page);
  expect(await gapOf(page)).toBeGreaterThan(1);
  release();
  await expect.poll(() => gapOf(page)).toBeLessThanOrEqual(1);
  await link(page, '/decisions').click();
  await expect(page).toHaveURL(/\/decisions$/);
  await page.mouse.move(700, 400);
  expect(await gapOf(page)).toBeLessThanOrEqual(1);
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
