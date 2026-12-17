import type { Locator, Page } from '@playwright/test';
import { seedConsoleProjects } from './support/console-project';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { settled } from './support/motion';
import { press } from './support/press';
import { enrolRunner } from './support/runner';
import { apiClient } from './support/stack';
import { createItem } from './support/tracker-seed';

/**
 * #1423 S8, the phone pass (UX audit F1, F3, F4, B5, D3, D4; UI audit V9) on the real local stack, at 390 px (the
 * iphone project) and 1440 px (desktop), with a few checks at 375 and 768 where the audit saw them break:
 * - F3: a project's top bar names the project; what does not fit beside the name folds into «Ещё».
 * - F4: Artifacts on the phone is one header row over an edge-to-edge canvas; nothing on the page reaches past 390.
 * - B5: the Limits hero tiles never cut a value.
 * - D3: a task on the phone runs edge to edge, its words at the screen's 16 px inset.
 * - F1/V9: a route's heading takes focus with no ring after a click or a tap, and a ring that hugs its words after a key.
 * - D4: the setup result's stamp stands beside its text; the canvas overlays stack in one corner; Go to never truncates.
 */
const SLUG = 'team-console';
const PHONE_INSET = 16;
let task = 0;

const isPhone = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 900;

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error(`${String(locator)} has no box`);
  }
  return {
    left: box.x,
    right: box.x + box.width,
    top: box.y,
    bottom: box.y + box.height,
    width: box.width,
  };
}

const overlaps = (a: Box, b: Box): boolean =>
  a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

/** The elements whose own text is cut by their box (`scrollWidth > clientWidth`), as their text. */
async function clippedIn(page: Page, selector: string): Promise<string[]> {
  return page
    .locator(selector)
    .evaluateAll((elements) =>
      elements
        .filter((element) => element.scrollWidth > element.clientWidth + 1)
        .map((element) => element.textContent?.trim() ?? ''),
    );
}

/** The heading's ring as drawn now, and how much wider its box is than its words. */
async function ringOf(heading: Locator): Promise<{ outline: string; slack: number }> {
  return heading.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const words = range.getBoundingClientRect().width;
    const style = getComputedStyle(element);
    return {
      outline: style.outlineStyle === 'none' || style.outlineWidth === '0px' ? 'none' : style.outlineStyle,
      slack: element.getBoundingClientRect().width - words,
    };
  });
}

test.describe('#1423 S8: the phone pass', () => {
  test.beforeAll(async ({ stack }, info) => {
    requireLocalStack(stack);
    await seedConsoleProjects(stack, info.workerIndex, {
      repos: [`geeera/${SLUG}`, 'geeera/design-board'],
    });
    const api = await apiClient(stack);
    try {
      // A runner that has reported no window yet: the Limits hero says «неизвестно» for the next reset.
      await enrolRunner(api, 'all');
      task = await createItem(api, SLUG, {
        title: 'A paper sound on the stamp',
        body: 'The stamp lands with a soft paper sound.',
      });
    } finally {
      await api.dispose();
    }
  });

  test('F3: a project names itself in the phone top bar; the rest folds into «Ещё» and still works', async ({
    page,
  }) => {
    await page.goto(`/p/${SLUG}/board`);
    if (!isPhone(page)) {
      // From 900 px the sidebar carries the projects and the space's own heading the name.
      await expect(page.getByRole('heading', { level: 1, name: SLUG })).toBeVisible();
      await expect(page.locator('.shell__bar')).toHaveCount(0);
      return;
    }
    const name = page.getByTestId('shell-switch-name');
    await expect(name).toHaveText(SLUG);
    expect(await clippedIn(page, '[data-testid="shell-switch-name"]'), 'the name is not cut').toEqual([]);
    const bar = page.locator('header.shell__bar');
    await expect(bar.getByTestId('environment-mark')).toBeVisible();
    await expect(bar.getByTestId('new-task-open')).toBeVisible();
    await expect(bar.getByTestId('commands-open')).toBeVisible();
    const more = bar.getByTestId('action-bar-more');
    await expect(more).toBeVisible();
    await expect(more).toHaveAccessibleName(ru('ui.moreActions'));
    // Nothing in the bar reaches past the screen.
    const width = page.viewportSize()?.width ?? 0;
    expect((await boxOf(more)).right).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await expectAccessible(page, 'project top bar at 390');

    // A folded action is still the same action: «Аналитика проекта» from «Ещё» opens the project's analytics.
    await press(more);
    const menu = page.getByRole('menu', { name: ru('ui.moreActions') });
    await expect(menu).toBeVisible();
    await press(menu.getByRole('menuitem', { name: ru('analytics.projectLink') }));
    await expect(page).toHaveURL(/\/analytics/);

    // Cross-project screens keep their own title and all three actions: nothing to fold there.
    await page.goto('/needs-you');
    await expect(page.getByTestId('shell-switch-name')).toHaveText(ru('shell.needsYou'));
    await expect(bar.getByTestId('bar-settings')).toBeVisible();
    await expect(bar.getByTestId('action-bar-more')).toBeHidden();
  });

  test('F4: Artifacts is one header row over a canvas sized to the screen, nothing past its width (D4: Go to whole, overlays apart)', async ({
    page,
  }) => {
    await page.goto(`/p/${SLUG}/artifacts`);
    await expect(page.getByTestId('canvas-frame').first()).toBeVisible();
    await settled(page);
    const width = page.viewportSize()?.width ?? 0;
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'the page').toBeLessThanOrEqual(
      width,
    );
    // Every box of the section outside the canvas's panned layers (its world and grid, clipped by the canvas) and
    // the feature chips' own scroller ends inside the screen.
    const past = await page.evaluate((limit) => {
      const root = document.querySelector('tc-artifacts-section-page');
      return [...(root?.querySelectorAll<HTMLElement>('*') ?? [])]
        .filter((element) => element.closest('.dc__world, .dc__grid, .dc__bar-chips') === null)
        .filter((element) => element.getBoundingClientRect().right > limit + 0.5)
        .map((element) => element.className || element.tagName);
    }, width);
    expect(past, 'boxes past the screen').toEqual([]);

    const canvas = await boxOf(page.getByTestId('canvas'));
    if (isPhone(page)) {
      const head = await boxOf(page.locator('.dc__head').first());
      expect(head.bottom - head.top, 'one header row').toBeLessThanOrEqual(56);
      await expect(page.locator('.dc__segments')).toHaveCount(0);
      expect(canvas.left, 'edge to edge').toBe(0);
      expect(canvas.right).toBe(width);
      expect(canvas.top - head.bottom, 'the canvas right under the header').toBeLessThanOrEqual(16);
      // Down to the tab bar, and the canvas's feature bar in view above it.
      const tabs = await boxOf(page.locator('nav[tc-tab-bar]'));
      expect(Math.abs(canvas.bottom - tabs.top), 'the canvas ends at the tab bar').toBeLessThanOrEqual(2);
      const features = await boxOf(page.locator('.dc__bar'));
      expect(features.bottom).toBeLessThanOrEqual(tabs.top + 1);

      // «Вид» holds both switches; a pick says itself on the button.
      const view = page.getByTestId('canvas-view-open');
      await expect(view).toHaveText(ru('canvas.viewMenu.open'));
      await press(view);
      const menu = page.getByRole('menu', { name: ru('canvas.viewMenu.open') });
      await expect(menu.getByRole('menuitemradio', { name: ru('canvas.filter.all') })).toHaveAttribute(
        'aria-checked',
        'true',
      );
      await press(menu.getByRole('menuitemradio', { name: ru('canvas.filter.waiting') }));
      await expect(view).toHaveText(ru('canvas.viewMenu.active', { filter: ru('canvas.filter.waiting') }));
      await expectAccessible(page, 'Artifacts at 390');
      return;
    }

    const jump = page.getByTestId('canvas-jump-open');
    await expect(jump).toHaveText(ru('canvas.jumpLabel'));
    expect(await clippedIn(page, '[data-testid="canvas-jump-open"]'), 'Go to is whole').toEqual([]);
    const minimap = await boxOf(page.getByTestId('canvas-minimap'));
    const zoom = await boxOf(page.locator('.dc__zoom'));
    expect(overlaps(minimap, zoom), 'the minimap clear of the zoom bar').toBe(false);
    expect(minimap.right).toBeLessThanOrEqual(canvas.right);
    expect(zoom.bottom).toBeLessThanOrEqual(canvas.bottom);
  });

  test('B5: the Limits hero cuts no value at 375, 390, 768 and 1440', async ({ page }) => {
    const widths = isPhone(page) ? [375, 390] : [768, 1440];
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/limits');
      await expect(page.getByTestId('limits-hero')).toBeVisible();
      await expect(page.getByTestId('limits-hero')).toContainText(ru('limits.hero.resetUnknown'));
      await settled(page);
      expect(await clippedIn(page, '.hero__value, .hero__caption, .hero__tile dt'), `at ${width}`).toEqual(
        [],
      );
      const hero = await boxOf(page.getByTestId('limits-hero'));
      for (const tile of await page.locator('.hero__tile').all()) {
        expect((await boxOf(tile)).right, `a tile inside the hero at ${width}`).toBeLessThanOrEqual(
          hero.right,
        );
      }
    }
  });

  test('D3: a task on the phone runs edge to edge with its words at the screen inset', async ({ page }) => {
    await page.goto(`/p/${SLUG}/t/${String(task)}`);
    const screen = page.locator('tc-task-screen');
    await expect(page.getByTestId('task-title')).toBeVisible();
    // The phone's drill-in slides the page in; measure where it lands.
    await settled(page);
    const box = await boxOf(screen);
    const title = await boxOf(page.getByTestId('task-title'));
    if (isPhone(page)) {
      expect(box.left, 'no inset on the left').toBe(0);
      expect(box.right, 'no inset on the right').toBe(page.viewportSize()?.width ?? 0);
      expect(Math.round(title.left), 'the words at 16 px').toBe(PHONE_INSET);
      expect(
        await screen.evaluate((element) => getComputedStyle(element).borderLeftWidth),
        'no card frame',
      ).toBe('0px');
      await expectAccessible(page, 'task at 390');
    } else {
      // The pane beside the board is unchanged.
      expect(box.width).toBeGreaterThan(400);
      expect(box.right).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
    }
  });

  test('F1/V9: a heading reached by a click or a tap shows no ring; reached by a key, a ring that hugs its words', async ({
    page,
  }) => {
    const runnersHeading = page.locator('h1.subpage__title');
    const runnersLink = page.getByTestId('runners-entry').getByRole('link');

    // By pointer: Settings from the shell, then Runners from its list.
    await page.goto('/needs-you');
    await expect(page.locator('h1.tc-page__title')).toBeAttached();
    await press(
      isPhone(page)
        ? page.getByTestId('bar-settings')
        : page.locator('nav').getByRole('button', { name: ru('shell.settings') }),
    );
    await expect(page).toHaveURL(/\/settings$/);
    const settingsHeading = page.locator('h1.tc-page__title');
    await expect(settingsHeading).toBeFocused();
    expect((await ringOf(settingsHeading)).outline, 'no ring on Settings after a pointer').toBe('none');
    await press(runnersLink);
    await expect(runnersHeading).toBeFocused();
    expect((await ringOf(runnersHeading)).outline, 'no ring on Runners after a pointer').toBe('none');

    // The same way by the keyboard: the ring shows, no wider than the words.
    await page.goto('/settings');
    await expect(settingsHeading).toBeFocused();
    await runnersLink.focus();
    await page.keyboard.press('Enter');
    await expect(runnersHeading).toBeFocused();
    const ring = await ringOf(runnersHeading);
    expect(ring.outline, 'a ring after a key').toBe('solid');
    expect(ring.slack, 'the ring hugs the words').toBeLessThanOrEqual(1);
  });

  test('D4: the setup result’s stamp stands beside its words, never over them', async ({ page }) => {
    await page.goto(`/settings/projects/${SLUG}`);
    const result = page.getByTestId('setup-result');
    await expect(result).toBeVisible();
    await settled(page);
    const stamp = await boxOf(result.locator('.tc-card__stamp'));
    const words = result.locator('[tc-card-title], .tc-card__body > *, .tc-card__meta');
    expect(await words.count()).toBeGreaterThan(1);
    for (const element of await words.all()) {
      const box = await boxOf(element);
      expect(overlaps(stamp, box), `the stamp over «${(await element.textContent())?.trim()}»`).toBe(false);
    }
    expect(stamp.right).toBeLessThanOrEqual((await boxOf(result)).right);
  });
});
