import type { Page } from '@playwright/test';
import { expect, requireLocalStack, test } from './support/fixtures';
import { seed } from './support/stack';

/**
 * The Monitor's colour field (#1180, `monitor.css`) drifts forever, and --dur-pulse never collapses under reduced
 * motion, so the loop is stopped outright: by the OS preference, or by the app's own `data-motion` choice (#1233).
 */

test.beforeAll(async ({ stack }) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console']);
});

const fieldAnimation = (page: Page): Promise<string> =>
  page.getByTestId('overview-hero').evaluate((el) => getComputedStyle(el, '::before').animationName);

async function openHero(page: Page): Promise<void> {
  await page.goto('/overview');
  await expect(page.getByTestId('overview-hero')).toBeVisible();
}

test('the colour field drifts when motion is not reduced', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openHero(page);
  expect(await fieldAnimation(page)).toMatch(/tc-monitor-drift$/);
});

test('the colour field stands still under prefers-reduced-motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openHero(page);
  expect(await fieldAnimation(page)).toBe('none');
});

test('data-motion="reduce" stops the field without the OS preference', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openHero(page);
  await page.evaluate(() => document.documentElement.setAttribute('data-motion', 'reduce'));
  expect(await fieldAnimation(page)).toBe('none');
});

test('data-motion="full" keeps the field drifting under the OS preference', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openHero(page);
  await page.evaluate(() => document.documentElement.setAttribute('data-motion', 'full'));
  expect(await fieldAnimation(page)).toMatch(/tc-monitor-drift$/);
});
