import type { Page } from '@playwright/test';
import type { DesignBoardDto } from '@shared/contracts';
import { animationsSettled } from './support/axe';
import {
  canvasFrame,
  canvasShot,
  isPhoneViewport,
  openCanvasAt,
  openCanvasJump,
  openDesignFromCanvas,
} from './support/design-canvas';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { seed } from './support/stack';

/**
 * «Артефакты» as a canvas (#780 S5) on the fixture repositories: the board loads from one read, J jumps to a feature
 * and writes `?f=`, the keyboard zooms and fits, a screenshot opens the #277 viewer, and a feature with a
 * `tc-design/v1` document draws its frames live through the sandboxed renderer. axe on each state.
 */
const BOARD = '/api/v1/projects/team-console/designs/board';
const DESIGN_ISSUE = 90004;
const LIVE_ISSUE = 781;

const dialog = (page: Page) => page.locator('tc-sheet-container[role="dialog"]');

/** The board layer's zoom, read from its transform. */
async function zoomOf(page: Page): Promise<number> {
  return page
    .locator('.dc__world')
    .evaluate((element) => new DOMMatrixReadOnly(getComputedStyle(element).transform).a);
}

test.describe('the Artifacts canvas', () => {
  test.beforeAll(async ({ stack }) => {
    requireLocalStack(stack);
    await seed(stack, ['geeera/team-console', 'geeera/design-board']);
  });

  test('loads every design feature from one read, with no list left', async ({ page, request }) => {
    const board = (await (await request.get(BOARD)).json()) as DesignBoardDto;
    expect(board.features.map((feature) => feature.issue)).toContain(DESIGN_ISSUE);

    await page.goto('/p/team-console/artifacts');
    await expect(page.getByRole('heading', { level: 2, name: ru('artifacts.title') })).toBeVisible();
    await expect(page.getByRole('region', { name: ru('canvas.label') })).toBeVisible();
    await expect(page.getByTestId('canvas-frame')).toHaveCount(board.features.length);
    await expect(canvasFrame(page, DESIGN_ISSUE).getByTestId('canvas-mark')).toHaveText(
      ru('canvas.mark.shots'),
    );
    await expect(page.getByTestId('artifact')).toHaveCount(0);
    await animationsSettled(page);
    await expectAccessible(page, 'Artifacts canvas');
  });

  test('J jumps to a feature, writes ?f= in place, and says where it went', async ({ page }) => {
    await page.goto('/p/team-console/artifacts');
    await expect(canvasFrame(page, DESIGN_ISSUE)).toBeVisible();
    const historyLength = await page.evaluate(() => history.length);
    const field = await openCanvasJump(page);
    await field.fill('нет такого');
    await expect(page.getByTestId('canvas-jump')).toContainText(ru('canvas.jumpNone', { q: 'нет такого' }));
    await field.fill(String(DESIGN_ISSUE));
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`[?&]f=${DESIGN_ISSUE}`));
    expect(await page.evaluate(() => history.length)).toBe(historyLength);
    await expect(page.getByTestId('canvas-announce')).toContainText(`#${DESIGN_ISSUE}`);
    await expect(page.locator(`[data-stop="f:${DESIGN_ISSUE}"]`)).toBeFocused();
  });

  test('zooms with the keys and fits everything with 1', async ({ page }) => {
    await openCanvasAt(page, 'team-console', DESIGN_ISSUE);
    await page.getByTestId('canvas').focus();
    await animationsSettled(page);
    const before = await zoomOf(page);
    await page.keyboard.press('-');
    await expect.poll(() => zoomOf(page)).toBeLessThan(before);
    await page.keyboard.press('+');
    await page.keyboard.press('+');
    await expect.poll(() => zoomOf(page)).toBeGreaterThan(before);
    await page.keyboard.press('1');
    await expect(page.getByTestId('canvas-announce')).toHaveText(ru('canvas.a11y.fitAll'));
  });

  test('a pan moves the grid by transform only, so its background never paints again (#1234)', async ({
    page,
  }) => {
    await openCanvasAt(page, 'team-console', DESIGN_ISSUE);
    await animationsSettled(page);
    const grid = page.locator('.dc__grid');
    const gridStyle = () =>
      grid.evaluate((element) => {
        const style = getComputedStyle(element);
        return { position: style.backgroundPosition, size: style.backgroundSize, transform: style.transform };
      });
    const before = await gridStyle();
    expect(await grid.evaluate((element) => getComputedStyle(element).willChange)).toBe('transform');

    const box = await page.getByTestId('canvas').boundingBox();
    if (box === null) throw new Error('the canvas has no box');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 37, box.y + box.height / 2 - 23, { steps: 8 });
    await expect.poll(async () => (await gridStyle()).transform).not.toBe(before.transform);
    const during = await gridStyle();
    await page.mouse.up();

    expect(during.position).toBe(before.position);
    expect(during.size).toBe(before.size);
  });

  test('a screenshot opens the design viewer on that screen, and Esc gives the focus back', async ({
    page,
  }) => {
    const shot = await openDesignFromCanvas(page, 'team-console', DESIGN_ISSUE);
    await expect(dialog(page)).toBeVisible();
    await expect(page.getByTestId('viewer-screen')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(shot).toBeFocused();
  });

  test('a design with a live document draws its frames through the sandboxed renderer', async ({ page }) => {
    await openCanvasAt(page, 'design-board', LIVE_ISSUE);
    const frame = canvasFrame(page, LIVE_ISSUE);
    await expect(frame.getByTestId('canvas-mark')).toHaveText(ru('canvas.mark.live'));
    const live = page.locator('tc-design-renderer-frame iframe').first();
    await expect(live).toBeAttached();
    await expect(live).toHaveAttribute('sandbox', 'allow-scripts');
    await expect(live).toHaveAttribute('aria-hidden', 'true');
    const shot = canvasShot(page, LIVE_ISSUE, isPhoneViewport(page) ? 'phone' : 'mac');
    await expect(shot).toHaveAttribute('data-kind', 'live');
    await animationsSettled(page);
    await expectAccessible(page, 'Artifacts canvas, live frames');
  });
});
