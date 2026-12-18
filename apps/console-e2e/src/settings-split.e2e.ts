import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { seedConsoleProjects } from './support/console-project';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { settled } from './support/motion';
import { scrollPageTo, scrollSettled } from './support/section-index';

/**
 * Settings on split sections (#1423 S4b; UX audit B2/O3, UI audit §2.3). From a 960 px frame a section's heading sits
 * in a label column beside its control, Runners gets the sticky section index Team has, the index marks the section
 * being read with `aria-current`, and the placement note is said once. Below that everything stacks as before: no
 * index, nothing sideways. `TC_SHOTS_DIR` keeps a full-page capture of each screen for the owner.
 */
const SHOTS = process.env['TC_SHOTS_DIR'] ?? '';

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error(`${String(locator)} has no box`);
  }
  return {
    left: Math.round(box.x),
    right: Math.round(box.x + box.width),
    top: Math.round(box.y),
    bottom: Math.round(box.y + box.height),
  };
}

async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === '') {
    return;
  }
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}

async function hasSidewaysScroll(page: Page): Promise<boolean> {
  return page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll<HTMLElement>('main')].some(
      (element) => element.scrollWidth > element.clientWidth + 1,
    ),
  );
}

async function openRunners(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto('/settings/runners');
  await expect(page.getByTestId('runners-machines')).toBeVisible();
  await expect(page.getByTestId('runners-dispatch')).toBeVisible();
  await settled(page);
}

test.beforeEach(async ({ stack }, testInfo) => {
  requireLocalStack(stack);
  await seedConsoleProjects(stack, testInfo.workerIndex, { repos: ['geeera/team-console'] });
});

test.describe('desktop', () => {
  test.beforeEach(async ({ page }) => {
    test.skip((page.viewportSize()?.width ?? 0) < 900, 'the wide frame: the desktop project');
  });

  test('Settings at 1440: each group title beside its rows, one screen shorter than before', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/settings');
    const device = page.getByTestId('device-group');
    await expect(device.getByRole('heading', { level: 2, name: ru('settings.groups.device') })).toBeVisible();
    await expect(page.getByTestId('env-entry')).toBeVisible();
    await settled(page);
    await shoot(page, 'settings-1440');
    // #1531: a group's title (or the operator row's kicker) in the label column, its rows beside it.
    for (const [group, row] of [
      [page.getByTestId('connections-group'), page.getByTestId('gh-section')],
      [device, page.getByTestId('app-section')],
      [page.getByTestId('env-section'), page.getByTestId('env-entry')],
    ] as const) {
      const heading = await boxOf(group.getByRole('heading', { level: 2 }));
      const first = await boxOf(row);
      expect(heading.right, 'the title is left of its rows').toBeLessThan(first.left);
      expect(Math.abs(heading.top - first.top), 'the title starts level with its rows').toBeLessThanOrEqual(
        24,
      );
    }
    // Seven sections in one 900 px screen and a bit: 1260 px before the split, 952 before the groups (#1531).
    expect(await page.evaluate(() => document.querySelector('main')?.scrollHeight ?? 0)).toBeLessThanOrEqual(
      1100,
    );
    await expectAccessible(page, 'Settings, split sections at 1440');
  });

  test('Runners at 1440: a sticky index beside the sections marks the one being read and jumps to a pick', async ({
    page,
  }) => {
    await openRunners(page, 1440, 900);
    await shoot(page, 'runners-1440');
    const index = page.getByTestId('runners-index');
    await expect(index).toBeVisible();
    const indexBox = await boxOf(index);
    expect(indexBox.right).toBeLessThan((await boxOf(page.getByTestId('runners-machines'))).left);
    const machines = index.getByRole('link', { name: ru('runners.machines') });
    await expect(machines).toHaveAttribute('aria-current', 'location');

    // The placement note is said once above both editors.
    await expect(page.getByText(ru('runners.policy.note'))).toHaveCount(1);

    const project = index.getByRole('link', { name: ru('runners.policy.project') });
    await project.focus();
    await page.keyboard.press('Enter');
    const heading = page.getByTestId('runners-policy-project').getByRole('heading', { level: 3 });
    await expect(heading).toBeFocused();
    await scrollSettled(page);
    await expect(project).toHaveAttribute('aria-current', 'location');
    await expect(machines).not.toHaveAttribute('aria-current', 'location');
    // The jump leaves room above the heading for its focus ring; the index stays in view beside it.
    // The document scrolls on a wide screen: the room is measured from the viewport's top.
    expect((await boxOf(heading)).top, 'room above the heading').toBeGreaterThanOrEqual(16);
    await expect(index).toBeInViewport();

    // #1423 S4b rework: the account default, though the project's section follows close under it.
    const account = index.getByRole('link', { name: ru('runners.policy.account') });
    await account.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('runners-policy-account').getByRole('heading', { level: 3 })).toBeFocused();
    await scrollSettled(page);
    await expect(account).toHaveAttribute('aria-current', 'location');

    // The short last section, which never reaches the top: picked, and again when the owner scrolls to the end.
    const dispatch = index.getByRole('link', { name: ru('runners.dispatch.title') });
    await dispatch.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('runners-dispatch').getByRole('heading', { level: 4 })).toBeFocused();
    await scrollSettled(page);
    await expect(dispatch).toHaveAttribute('aria-current', 'location');
    await scrollPageTo(page, 0);
    await expect(machines).toHaveAttribute('aria-current', 'location');
    await scrollPageTo(page, 'end');
    await expect(dispatch).toHaveAttribute('aria-current', 'location');
    await expect(index.locator('[aria-current="location"]')).toHaveCount(1);
    await expectAccessible(page, 'Settings › Runners, section index at 1440');
  });

  test('Actions and Environment at 1440: the outcome or a group title in the label column', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/settings/projects/team-console/actions');
    const summary = page.getByTestId('actions-summary');
    await expect(summary).toBeVisible();
    await settled(page);
    await shoot(page, 'actions-1440');
    const ledger = page.locator('tc-actions-setup-ledger');
    expect((await boxOf(summary)).right).toBeLessThan((await boxOf(ledger)).left);

    await page.goto('/settings/environment');
    const group = page.getByTestId('env-group').first();
    await expect(group).toBeVisible();
    await settled(page);
    await shoot(page, 'environment-1440');
    expect((await boxOf(group.getByRole('heading', { level: 2 }))).right).toBeLessThan(
      (await boxOf(group.getByRole('list'))).left,
    );
    await expectAccessible(page, 'Settings › Environment, split groups at 1440');
  });
});

test('on a 375 px phone the sections stack: no index, the heading above its control, nothing sideways', async ({
  page,
}, testInfo) => {
  test.skip(!testInfo.project.name.startsWith('iphone'), 'the phone project');
  await openRunners(page, 375, 812);
  await expect(page.getByTestId('runners-index')).toBeHidden();
  await shoot(page, 'runners-375');
  expect(await hasSidewaysScroll(page)).toBe(false);

  await page.goto('/settings');
  const push = page.getByTestId('push-section');
  await expect(push.getByRole('heading', { level: 3, name: ru('push.title'), exact: true })).toBeVisible();
  await settled(page);
  await shoot(page, 'settings-375');
  const heading = await boxOf(push.getByRole('heading', { level: 3, name: ru('push.title'), exact: true }));
  expect(heading.bottom).toBeLessThanOrEqual((await boxOf(push.locator('tc-push-settings-card'))).top);
  const group = await boxOf(page.getByTestId('device-group').getByRole('heading', { level: 2 }));
  expect(group.bottom).toBeLessThanOrEqual((await boxOf(page.getByTestId('app-section'))).top);
  expect(await hasSidewaysScroll(page)).toBe(false);
  await expectAccessible(page, 'Settings, stacked on the phone');
});
