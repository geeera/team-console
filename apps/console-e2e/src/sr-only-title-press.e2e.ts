import type { Locator, Page } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { heldMousePress } from './support/press';
import { emulatePush, fakePushDevice } from './support/push';
import { seed } from './support/stack';

/**
 * A page title kept for assistive tech on the phone (`tcSrOnlyWithTopBar`) takes route-arrival focus and must not change
 * layout when it gets or loses it (#1031): a mouse press that moves focus off it would otherwise collapse it between
 * `mousedown` and `mouseup`, move the control out from under the pointer and lose the press (#959). A real, held
 * mouse press at phone width, so the desktop Chromium project only: a finger's tap delivers the click before the
 * collapse and would pass for the wrong reason.
 */
test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async ({ stack, hasTouch }) => {
  test.skip(hasTouch === true, 'a mouse press: desktop project only');
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console']);
});

const title = (page: Page): Locator => page.locator('h1.tc-page__title');

/**
 * Without this the press could pass for the wrong reason: once the page scrolls again on its own, Chrome's scroll
 * anchoring compensates a size change above the viewport, and a press point off screen would make the browser
 * scroll first. `expectedScrollY` is the position the test itself settled on — 0 unless it scrolled the target into
 * view first, the way a user would (#1534) — so this only guards against a *further*, unintended scroll.
 */
async function expectPressable(page: Page, target: Locator, expectedScrollY = 0): Promise<void> {
  expect(await page.evaluate(() => window.scrollY), 'the page has not scrolled further').toBe(
    expectedScrollY,
  );
  const box = await target.boundingBox();
  const viewport = page.viewportSize();
  expect(box, 'the target is rendered').not.toBeNull();
  expect(viewport).not.toBeNull();
  if (box === null || viewport === null) {
    return;
  }
  const centre = box.y + box.height / 2;
  expect(centre, 'the press point is inside the viewport').toBeGreaterThan(0);
  expect(centre, 'the press point is inside the viewport').toBeLessThan(viewport.height);
}

test('Settings: the first mouse press after arrival turns push on, the focused title stays hidden', async ({
  page,
  context,
  stack,
}) => {
  const subscription = await fakePushDevice(stack);
  await emulatePush(context, subscription, { permission: 'default', isSubscribed: false });

  await page.goto('/settings');
  const off = page.getByTestId('push-off');
  await expect(off).toBeVisible();
  await expect(title(page)).toBeFocused();
  // Soft, so a regression of the directive itself is named and the press below still shows its effect.
  await expect.soft(title(page)).toHaveClass(/\btc-sr-only\b/);
  const enable = off.getByRole('button', { name: ru('push.enable') });
  // Since #1531 the Connections group comes first and Turn on sits below the 390 × 844 fold (#1534: the placement
  // itself is an owner decision, left as is) — scroll to it once, the way a user would, before the held press.
  await enable.scrollIntoViewIfNeeded();
  const scrollY = await page.evaluate(() => window.scrollY);
  await expectPressable(page, enable, scrollY);

  await heldMousePress(page, enable);

  // Turning push on is itself the proof the press landed on the right control, not a moved one: the card's own
  // body legitimately loses its hint line going off → on, so the page may settle at a different scrollY by scroll
  // anchoring — that is not the mid-press shift #959/#1031 guard against, which the line above already rules out.
  await expect(page.getByTestId('push-on')).toBeVisible();
  await expectAccessible(page, 'Settings at phone width, push on');
});

test('Needs you: after the nudge is dismissed, the next mouse press opens the batch approval', async ({
  page,
  context,
  stack,
}) => {
  const subscription = await fakePushDevice(stack);
  await emulatePush(context, subscription, { permission: 'default', isSubscribed: false });

  await page.goto('/needs-you');
  await expect(page.locator('li[data-number]').first()).toBeVisible();
  // A plain click: it is the dismissal that moves focus to the title, the press under test is the next one.
  await page.getByTestId('push-nudge-later').click();
  await expect(page.getByTestId('push-nudge')).toHaveCount(0);
  await expect(title(page)).toBeFocused();
  // Soft, so a regression of the directive itself is named and the press below still shows its effect.
  await expect.soft(title(page)).toHaveClass(/\btc-sr-only\b/);
  // The first card's answers sit below the fold; this control shares the title's row and moves when it resizes.
  const batch = page.getByTestId('batch-approve');
  await expectPressable(page, batch);

  await heldMousePress(page, batch);

  await expect(page.getByRole('alertdialog', { name: ru('commands.batch.title') })).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expectAccessible(page, 'Needs you at phone width, batch approval open');
});
