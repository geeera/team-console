import { expect, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { seed } from './support/stack';

/**
 * The CDK's live announcer (#1524): its element relies on the global `.cdk-visually-hidden` rule, which
 * `LiveAnnouncer` itself never loads. On a fresh load of All projects it must stay a 1×1 box that adds nothing to the
 * page's height, so the announcement is heard, never seen as a stray line under the shell.
 */

test.beforeAll(async ({ stack }) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console', 'geeera/private-product']);
});

test('the live announcer on All projects is visually hidden and leaves the page height alone', async ({
  page,
}) => {
  await page.goto('/overview');
  await expect(page.getByRole('heading', { level: 1, name: ru('overview.title') })).toBeVisible();
  await expect(page.getByTestId('overview-row')).toHaveCount(2);
  const announcer = page.locator('.cdk-live-announcer-element');
  await expect(announcer).toHaveCount(1);
  await expect(announcer).not.toHaveText('');

  // Out of the flow, the body's height is the same with and without it, and its box ends inside the page: the
  // stray line #1524's QA caught was an in-flow 23 px row that pushed the page down.
  const measured = await announcer.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hidden = element as HTMLElement;
    const pageHeight = (): number => document.body.getBoundingClientRect().height;
    const withIt = pageHeight();
    const display = hidden.style.display;
    hidden.style.display = 'none';
    const withoutIt = pageHeight();
    hidden.style.display = display;
    return {
      width: box.width,
      height: box.height,
      bottom: box.bottom + window.scrollY,
      position: getComputedStyle(element).position,
      withIt,
      withoutIt,
    };
  });

  expect(measured.width).toBeLessThanOrEqual(1);
  expect(measured.height).toBeLessThanOrEqual(1);
  expect(measured.position).toBe('absolute');
  expect(measured.withIt).toBe(measured.withoutIt);
  expect(measured.bottom).toBeLessThanOrEqual(measured.withoutIt);
});
