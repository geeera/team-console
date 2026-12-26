import type { Locator, Page } from '@playwright/test';
import { expect, requireLocalStack, test } from './support/fixtures';
import { startOnPaperDesk, tokenColorOf } from './support/skin';
import { seed } from './support/stack';

/**
 * The one focus of text inputs (#1642): the box's edge turns ink and 2 px thick, with no glow, no gap and no shift, in
 * the chat composer and a form field alike, in both looks and with forced colours.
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

async function expectInkEdge(page: Page, field: Locator): Promise<void> {
  const box = boxOf(field);
  await expect(box).toBeVisible();
  const resting = await lookOf(box);
  expect(resting.outlineStyle).toBe('none');
  await field.focus();
  const focused = await lookOf(box);
  expect(focused).toEqual({
    outlineStyle: 'solid',
    outlineWidth: '2px',
    outlineOffset: '-2px',
    outlineColor: await tokenColorOf(page, 'var(--text)'),
    boxShadow: resting.boxShadow,
    rect: resting.rect,
  });
}

for (const skin of ['«Пульт»', 'Paper Desk'] as const) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`text inputs share one ink edge on focus (${skin}, ${colorScheme})`, async ({ page }) => {
      if (skin === 'Paper Desk') {
        await startOnPaperDesk(page);
      }
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.goto(`/p/${SLUG}/chat`);
      const composer = page.getByTestId('chat-field');
      await expectInkEdge(page, composer);
      // The box carries the edge, so the field inside draws no second one.
      await expect(composer).toHaveCSS('outline-style', 'none');

      await page.goto('/settings');
      await expectInkEdge(page, page.locator('.tc-select__trigger.tc-field-edge').first());
    });
  }
}

test('forced colours keep a visible outline on a focused input', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await page.goto(`/p/${SLUG}/chat`);
  const composer = page.getByTestId('chat-field');
  await composer.focus();
  await expect(boxOf(composer)).toHaveCSS('outline-style', 'solid');
  await expect(boxOf(composer)).toHaveCSS('outline-width', '2px');
});
