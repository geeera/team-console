import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { seedConsoleProjects } from './support/console-project';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { settled } from './support/motion';
import { emulatePush, fakePushDevice } from './support/push';

/**
 * The Settings root as one grouped list (#1531; #1423 UX audit B2, S10 P3-16). A page-sized title only over a group
 * of two or more rows, a kicker over a single one, "this device only" said once, and the root shorter than the seven
 * single-row sections it replaces. `TC_SHOTS_DIR` keeps a full-page capture of each width for the owner.
 */
const SHOTS = process.env['TC_SHOTS_DIR'] ?? '';

/**
 * The root's height on dev before #1531, measured on this stack with the same seed (GitHub connected, the operator
 * row shown): 952 px at 1440 (desktop) and 1488 px at 390 (iphone). #1547 added the «Проекты» group (one project
 * seeded) on top of that consolidation, measured here at 1022 px / 1537 px — the ceilings below keep that headroom
 * instead of the pre-#1547 numbers, so this still catches an unrelated regression without chasing every project row.
 */
const BEFORE = { 1440: 1080, 390: 1580 } as const;

interface Heading {
  readonly text: string;
  readonly fontSize: number;
  readonly rows: number;
}

async function headingsOf(page: Page): Promise<{ readonly kicker: number; readonly headings: Heading[] }> {
  return page.evaluate(() => {
    const root = document.querySelector('.settings') as HTMLElement;
    const kicker = root.querySelector('.tc-kicker') as HTMLElement;
    return {
      kicker: parseFloat(getComputedStyle(kicker).fontSize),
      headings: Array.from(root.querySelectorAll<HTMLElement>('h2')).map((heading) => ({
        text: heading.textContent?.trim() ?? '',
        fontSize: parseFloat(getComputedStyle(heading).fontSize),
        rows:
          heading.closest('section')?.querySelector('.settings__items')?.children.length ??
          heading.closest('section')?.querySelectorAll('[role="listitem"]').length ??
          0,
      })),
    };
  });
}

async function openRoot(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/settings');
  await expect(page.getByTestId('env-entry')).toBeVisible();
  await expect(page.getByTestId('gh-loading')).toBeHidden();
  await expect(page.getByTestId('push-section').locator('[tc-status-card]').first()).toBeVisible();
  await settled(page);
  if (SHOTS !== '') {
    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: join(SHOTS, `settings-root-${width}.png`), fullPage: true });
  }
}

test.beforeEach(async ({ stack }, testInfo) => {
  requireLocalStack(stack);
  await seedConsoleProjects(stack, testInfo.workerIndex, { repos: ['geeera/team-console'] });
});

for (const [width, project] of [
  [1440, 'desktop'],
  [390, 'iphone'],
] as const) {
  test(`at ${width}: no single row under a page-sized title, and the root is shorter than before`, async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== project, `the ${project} project`);
    await openRoot(page, width);

    const { kicker, headings } = await headingsOf(page);
    // #1544: on the phone «Это устройство» comes first, so the push switch is on the first screen — «Проекты»
    // (#1547 P1-4) trails it there, while it leads on the desktop as the page's prominent entry point; the console
    // group (#750, operator only) is last on both.
    expect(headings.map((heading) => heading.text)).toEqual(
      width === 390
        ? [
            ru('settings.groups.device'),
            ru('settings.groups.connections'),
            ru('settings.projects.title'),
            ru('settings.groups.console'),
          ]
        : [
            ru('settings.projects.title'),
            ru('settings.groups.connections'),
            ru('settings.groups.device'),
            ru('settings.groups.console'),
          ],
    );
    for (const heading of headings) {
      if (heading.fontSize > kicker) {
        expect(heading.rows, `${heading.text} holds two or more rows`).toBeGreaterThanOrEqual(2);
      }
    }
    // The device group says it once; no row repeats it.
    await expect(page.getByText(ru('settings.groups.deviceLead'))).toHaveCount(1);
    // P3-16: Runners is a machine, not a play button; the operator row speaks the owner's words.
    await expect(page.getByTestId('runners-entry').locator('tc-icon')).toHaveAttribute('name', 'server');
    await expect(page.getByTestId('runners-entry')).toContainText(ru('runners.entry.sub'));
    await expect(page.locator('.settings')).not.toContainText('Worker');

    const height = await page.evaluate(() =>
      Math.round((document.querySelector('.settings') as HTMLElement).getBoundingClientRect().height),
    );
    testInfo.annotations.push({
      type: 'settings-root-height',
      description: `${width}: ${BEFORE[width]} → ${height}`,
    });
    expect(height, `the root at ${width} is shorter than dev's ${BEFORE[width]} px`).toBeLessThan(
      BEFORE[width],
    );

    // Every row keeps its destination.
    await expect(page.getByTestId('runners-entry').getByRole('link')).toHaveAttribute(
      'href',
      '/settings/runners',
    );
    // #1547 P1-4: the Projects group leads to the project's own settings/budget hub.
    await expect(page.getByTestId('project-entry').getByRole('link')).toHaveAttribute(
      'href',
      '/settings/projects/team-console',
    );
    await expect(page.getByTestId('env-entry').getByRole('link')).toHaveAttribute(
      'href',
      '/admin/environment/local',
    );
    await expectAccessible(page, `Settings root at ${width}`);
  });
}

test('at the real phone size (390×844): «Это устройство» comes before «Подключения», and the push switch needs no scroll (#1544)', async ({
  page,
  context,
  stack,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'the iphone project');
  const subscription = await fakePushDevice(stack);
  await emulatePush(context, subscription, { permission: 'default', isSubscribed: false });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/settings');
  await expect(page.getByTestId('env-entry')).toBeVisible();
  await expect(page.getByTestId('gh-loading')).toBeHidden();
  await expect(page.getByTestId('push-off')).toBeVisible();
  await settled(page);

  const deviceGroup = page.getByTestId('device-group');
  const connectionsGroup = page.getByTestId('connections-group');
  const deviceTop = (await deviceGroup.boundingBox())?.y ?? Number.POSITIVE_INFINITY;
  const connectionsTop = (await connectionsGroup.boundingBox())?.y ?? Number.NEGATIVE_INFINITY;
  expect(deviceTop, 'device group renders above the connections group').toBeLessThan(connectionsTop);
  // DOM order follows the visual one (#1544: `order` alone would have left them apart for Tab/a11y).
  expect(
    await page.evaluate(() => {
      const root = document.querySelector('.settings') as HTMLElement;
      const device = root.querySelector('[data-testid="device-group"]');
      const connections = root.querySelector('[data-testid="connections-group"]');
      return device !== null && connections !== null
        ? device.compareDocumentPosition(connections) === Node.DOCUMENT_POSITION_FOLLOWING
        : false;
    }),
  ).toBe(true);

  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  const box = await page.getByTestId('push-off').boundingBox();
  expect(box, 'the push switch is rendered').not.toBeNull();
  if (box !== null) {
    expect(box.y, 'the push switch starts inside the first screen').toBeGreaterThanOrEqual(0);
    expect(box.y + box.height, 'the push switch ends inside the first screen').toBeLessThanOrEqual(844);
  }
  await expectAccessible(page, 'Settings root at the real phone size');
});
