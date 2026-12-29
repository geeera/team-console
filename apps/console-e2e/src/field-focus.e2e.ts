import type { Locator, Page } from '@playwright/test';
import { expect, requireLocalStack, test } from './support/fixtures';
import { tokenColorOf } from './support/look';
import { seed } from './support/stack';

/**
 * The one focus of text inputs (#1642, calmer since #1649): the box's edge takes the accent and is thinner than the
 * 2 px focus ring, with no glow, no gap and no shift, in the chat composer and a form field alike, in both themes and
 * with forced colours.
 */

const SLUG = 'team-console';

test.beforeAll(async ({ stack }) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console']);
});

/** The nearest element that draws the input's box. */
const boxOf = (field: Locator): Locator =>
  field.locator(
    'xpath=ancestor-or-self::*[contains(@class, "tc-field-edge") or contains(@class, "tc-input")][1]',
  );

const lookOf = (box: Locator) =>
  box.evaluate((element) => {
    const { outlineStyle, outlineWidth, outlineOffset, outlineColor, boxShadow } = getComputedStyle(element);
    const { x, y, width, height } = element.getBoundingClientRect();
    return {
      outlineStyle,
      outlineWidth,
      outlineOffset,
      outlineColor,
      boxShadow,
      rect: { x, y, width, height },
    };
  });

/**
 * An outline width as this page computes it: the browser snaps it to whole device pixels, so 1.5 px reads 1 px on a
 * 1x screen and 1.33 px on the 3x phone.
 */
const outlineWidthOf = (page: Page, value: string): Promise<string> =>
  page.evaluate((width) => {
    const probe = document.createElement('span');
    probe.style.outline = `${width} solid`;
    document.body.append(probe);
    const computed = getComputedStyle(probe).outlineWidth;
    probe.remove();
    return computed;
  }, value);

async function expectCalmEdge(page: Page, field: Locator): Promise<void> {
  const box = boxOf(field);
  await expect(box).toBeVisible();
  const resting = await lookOf(box);
  expect(resting.outlineStyle).toBe('none');
  await field.focus();
  const focused = await lookOf(box);
  expect(focused).toEqual({
    outlineStyle: 'solid',
    outlineWidth: await outlineWidthOf(page, 'var(--field-focus-w)'),
    outlineOffset: '-1.5px',
    outlineColor: await tokenColorOf(page, 'var(--accent)'),
    boxShadow: resting.boxShadow,
    rect: resting.rect,
  });
  // Thinner than the 2 px ink edge it replaces, and never thinner than the hairline it covers.
  expect(parseFloat(focused.outlineWidth)).toBeLessThan(2);
  expect(parseFloat(focused.outlineWidth)).toBeGreaterThanOrEqual(1);
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`text inputs share one calm accent edge on focus (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.goto(`/p/${SLUG}/chat`);
    const composer = page.getByTestId('chat-field');
    await expectCalmEdge(page, composer);
    // The box carries the edge, so the field inside draws no second one.
    await expect(composer).toHaveCSS('outline-style', 'none');

    await page.goto('/settings');
    await expectCalmEdge(page, page.locator('.tc-select__trigger.tc-field-edge').first());
  });
}

test('forced colours keep a visible outline on a focused input', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await page.goto(`/p/${SLUG}/chat`);
  const composer = page.getByTestId('chat-field');
  await composer.focus();
  await expect(boxOf(composer)).toHaveCSS('outline-style', 'solid');
  await expect(boxOf(composer)).toHaveCSS(
    'outline-width',
    await outlineWidthOf(page, 'var(--field-focus-w)'),
  );
});
