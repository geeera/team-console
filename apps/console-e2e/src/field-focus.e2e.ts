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
    // In page coordinates: focusing a field below the fold scrolls it into view, which is no shift of the field.
    const { left, top, width, height } = element.getBoundingClientRect();
    const [x, y] = [left + window.scrollX, top + window.scrollY];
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
 * An outline's width and offset as this browser computes them for `width`: Chromium floors 1.5 px to 1 px at any
 * density, WebKit keeps it on a retina screen, so the expectation comes from the token, not from a copied number.
 */
const outlineOf = (page: Page, width: string): Promise<{ width: string; offset: string }> =>
  page.evaluate((value) => {
    const probe = document.createElement('span');
    probe.style.outline = `${value} solid`;
    probe.style.outlineOffset = `calc(${value} * -1)`;
    document.body.append(probe);
    const { outlineWidth, outlineOffset } = getComputedStyle(probe);
    probe.remove();
    return { width: outlineWidth, offset: outlineOffset };
  }, width);

async function expectCalmEdge(page: Page, field: Locator): Promise<void> {
  const box = boxOf(field);
  await expect(box).toBeVisible();
  const resting = await lookOf(box);
  expect(resting.outlineStyle).toBe('none');
  await field.focus();
  const focused = await lookOf(box);
  const calm = await outlineOf(page, 'var(--field-focus-w)');
  expect(focused).toEqual({
    outlineStyle: 'solid',
    outlineWidth: calm.width,
    outlineOffset: calm.offset,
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

// The system paints the edge and the resting border in one colour there, so focus has only its thickness to show.
test('forced colours show focus by an edge thicker than the resting border', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });

  const expectThickerEdge = async (field: Locator): Promise<void> => {
    const box = boxOf(field);
    await expect(box).toHaveCSS('outline-style', 'none');
    const border = await box.evaluate((element) => parseFloat(getComputedStyle(element).borderTopWidth));
    await field.focus();
    const focused = await lookOf(box);
    expect(focused.outlineStyle).toBe('solid');
    expect(parseFloat(focused.outlineWidth)).toBeGreaterThan(border);
  };

  await page.goto(`/p/${SLUG}/chat`);
  await expectThickerEdge(page.getByTestId('chat-field'));
  // A select has no caret to give its focus away.
  await page.goto('/settings');
  await expectThickerEdge(page.locator('.tc-select__trigger.tc-field-edge').first());
});
