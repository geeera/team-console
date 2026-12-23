import type { Locator, Page } from '@playwright/test';
import { seedConsoleProjects } from './support/console-project';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { settled } from './support/motion';
import { press } from './support/press';
import { enrolRunner } from './support/runner';
import { apiClient } from './support/stack';
import { pressTopBarAction } from './support/top-bar';
import { createItem } from './support/tracker-seed';

/**
 * #1423 S8, the phone pass (UX audit F1, F3, F4, B5, D3, D4; UI audit V9) on the real local stack, at 390 px (the
 * iphone project) and 1440 px (desktop), with a few checks at 375 and 768 where the audit saw them break:
 * - F3: a project's top bar names the project; what does not fit beside the name folds into «Ещё».
 * - F4: Artifacts on the phone is one header row over an edge-to-edge canvas; nothing on the page reaches past 390.
 * - B5: the Limits hero tiles never cut a value.
 * - D3: a task on the phone runs edge to edge, its words at the screen's 16 px inset.
 * - F1/V9: a route's heading takes focus with no ring after a click or a tap, and a ring that hugs its words after a key.
 * - D4: the setup result's stamp stands beside its text; the canvas overlays stack in one corner, which a fitted view
 *   keeps every card title out of; Go to never truncates.
 * - Folded notices: with unread notices the bell's menu name carries the count and «Ещё» a dot it also says.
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

/** The card titles in view that the canvas's corner (minimap, zoom bar) covers, by their text. */
async function titlesUnderCornerOf(page: Page): Promise<string[]> {
  const canvas = await boxOf(page.getByTestId('canvas'));
  const box = await boxOf(page.getByTestId('canvas-corner'));
  const under: string[] = [];
  for (const title of await page.locator('[data-testid="canvas-frame"] .cf__title').all()) {
    const rect = await title.boundingBox();
    if (rect === null || rect.width === 0) continue;
    const titleBox = {
      left: rect.x,
      right: rect.x + rect.width,
      top: rect.y,
      bottom: rect.y + rect.height,
      width: rect.width,
    };
    if (titleBox.right <= canvas.left || titleBox.left >= canvas.right) continue;
    if (titleBox.bottom <= canvas.top || titleBox.top >= canvas.bottom) continue;
    if (overlaps(titleBox, box)) under.push((await title.textContent())?.trim() ?? '');
  }
  return under;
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
    // The seeded runner never reported in, so the runner help's entry (#1552) folds here and «Ещё» says so.
    await expect(more).toHaveAccessibleName(
      ru('ui.moreActionsAttention', { attention: ru('runners.help.entry.attention') }),
    );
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

      // The header reads title, «Вид», refresh — at 390 and at 375 — with no one-item «Ещё».
      for (const narrow of [390, 375]) {
        await page.setViewportSize({ width: narrow, height: 844 });
        const header = page.locator('.dc__head').first();
        const refresh = header.getByTestId('canvas-check-again');
        await expect(refresh, `refresh in the row at ${narrow}`).toBeVisible();
        await expect(refresh).toHaveAccessibleName(ru('artifacts.checkAgain'));
        await expect(header.getByTestId('canvas-view-open')).toBeVisible();
        await expect(header.getByTestId('action-bar-more'), `no «Ещё» at ${narrow}`).toBeHidden();
        const row = await boxOf(header);
        expect(row.bottom - row.top, `one row at ${narrow}`).toBeLessThanOrEqual(56);
        expect((await boxOf(refresh)).right).toBeLessThanOrEqual(narrow);
      }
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

    // A fitted view — the one the canvas opens on, and «Вписать» — keeps every card title clear of that corner.
    const titlesUnderCorner = (): Promise<string[]> => titlesUnderCornerOf(page);
    expect(await titlesUnderCorner(), 'the opening view').toEqual([]);
    await press(page.locator('.dc__zoom').getByTestId('canvas-fit'));
    await settled(page);
    await page.waitForTimeout(500);
    expect(await titlesUnderCorner(), 'after «Вписать»').toEqual([]);
  });

  test('folded notices keep their count: the menu name says it and «Ещё» carries a dot it also says', async ({
    page,
  }) => {
    test.skip(!isPhone(page), 'the bell stands in the sidebar from 900 px');
    // The local owner has no notice inbox (notices.e2e.ts); the shell's one read answers three unread instead.
    await page.route(/\/api\/v1\/notices(\?.*)?$/, async (route) => {
      if (route.request().method() !== 'GET') {
        await route.fallback();
        return;
      }
      await route.fulfill({
        json: {
          notices: [0, 1, 2].map((i) => ({
            id: `01M6YSNJ00000000000000000${String(i)}`,
            accountId: '01M6YSNJ000000000000000001',
            kind: 'runner.scope_serving',
            payload: { projectSlug: SLUG, trigger: 'created', runnerCount: 1 },
            createdAt: '2026-11-20T10:00:00.000Z',
            readAt: null,
          })),
          unreadCount: 3,
        },
      });
    });
    await page.goto(`/p/${SLUG}/board`);
    const bar = page.locator('header.shell__bar');
    const more = bar.getByTestId('action-bar-more');
    // The runner help's entry (#1552) folds before the bell: the seeded runner never reported in.
    const attention = ru('ui.moreActionsAttention', {
      attention: `${ru('runners.help.entry.attention')}, ${ru('shell.noticesAttention')}`,
    });
    await expect(more).toHaveAccessibleName(attention);
    await expect(more).toHaveClass(/tc-icon-button--dot/);
    await expect(more.locator('.tc-draft-dot')).toBeVisible();
    await expectAccessible(page, 'top bar with unread notices folded');
    await press(more);
    const item = page
      .getByRole('menu', { name: ru('ui.moreActions') })
      .getByRole('menuitem', { name: ru('shell.noticesMenu', { count: '3' }) });
    await expect(item).toBeVisible();
    await press(item);
    await expect(page).toHaveURL(/\/notices$/);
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
        : page.locator('nav').getByRole('link', { name: ru('shell.settings') }),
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

    // The project's settings page, reached back from its Team page, by pointer then by key.
    const teamBack = page.getByTestId('team-back');
    const projectHeading = page.locator('h1.subpage__title');
    const projectName = new RegExp(`/settings/projects/${SLUG}$`);
    await page.goto(`/settings/projects/${SLUG}/team`);
    await press(teamBack);
    await expect(page).toHaveURL(projectName);
    await expect(projectHeading).toBeFocused();
    expect((await ringOf(projectHeading)).outline, 'no ring on the project after a pointer').toBe('none');
    await page.goto(`/settings/projects/${SLUG}/team`);
    await expect(teamBack).toBeVisible();
    await teamBack.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(projectName);
    await expect(projectHeading).toBeFocused();
    const projectRing = await ringOf(projectHeading);
    expect(projectRing.outline, 'a ring on the project after a key').toBe('solid');
    expect(projectRing.slack, 'the project ring hugs the words').toBeLessThanOrEqual(1);

    // A task opened from Find's results, by pointer then by key.
    const taskHeading = page.getByTestId('task-title');
    const findTask = async (): Promise<Locator> => {
      await page.goto(`/p/${SLUG}/questions`);
      if (isPhone(page)) {
        await pressTopBarAction(page, 'find-open', 'find.title');
      } else {
        await press(page.getByTestId('find-open'));
      }
      await page.getByLabel(ru('find.label')).fill('paper sound');
      const result = page.getByTestId('find-results').getByRole('link').first();
      await expect(result).toBeVisible();
      return result;
    };
    await press(await findTask());
    await expect(page).toHaveURL(new RegExp(`/p/${SLUG}/t/${String(task)}$`));
    await expect(taskHeading).toBeFocused();
    expect((await ringOf(taskHeading)).outline, 'no ring on the task after a pointer').toBe('none');
    const result = await findTask();
    await result.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/p/${SLUG}/t/${String(task)}$`));
    await expect(taskHeading).toBeFocused();
    const taskRing = await ringOf(taskHeading);
    expect(taskRing.outline, 'a ring on the task after a key').toBe('solid');
    expect(taskRing.slack, 'the task ring hugs the words').toBeLessThanOrEqual(1);

    // The phone's goal: its heading takes focus on arrival there (on a Mac focus stays on the pressed tab).
    if (isPhone(page)) {
      const goalTab = page.locator('nav[tc-tab-bar]').getByRole('link', { name: ru('space.goal') });
      const goalHeading = page.getByTestId('goal-title');
      await page.goto(`/p/${SLUG}/board`);
      await press(goalTab);
      await expect(goalHeading).toBeFocused();
      expect((await ringOf(goalHeading)).outline, 'no ring on the goal after a tap').toBe('none');
      await page.goto(`/p/${SLUG}/board`);
      await expect(goalTab).toBeVisible();
      await goalTab.focus();
      await page.keyboard.press('Enter');
      await expect(goalHeading).toBeFocused();
      const goalRing = await ringOf(goalHeading);
      expect(goalRing.outline, 'a ring on the goal after a key').toBe('solid');
      expect(goalRing.slack, 'the goal ring hugs the words').toBeLessThanOrEqual(1);
    }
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

  /** «Показать» on a desktop width with the details panel open; the zoom it settles at, in per cent. */
  async function showWaiting(page: Page, width: number, height: number): Promise<number> {
    await page.setViewportSize({ width, height });
    await page.goto(`/p/${SLUG}/artifacts`);
    await expect(page.getByTestId('canvas-frame').first()).toBeVisible();
    await settled(page);
    const waiting = page.getByTestId('canvas-waiting');
    await expect(waiting).toBeVisible();
    await press(waiting);
    await expect(page.locator('tc-canvas-details')).toBeVisible();
    await settled(page);
    // The camera eases over `--dur-slow`; measure where it lands.
    await page.waitForTimeout(600);
    return Number.parseInt((await page.getByTestId('canvas-zoom').textContent()) ?? '', 10);
  }

  /** The zoom «Показать» never goes below (`READABLE_ZOOM`, 11 / 45 of a frame title): titles stay words. */
  const READABLE_PERCENT = 24;
  const awaitingCards = (page: Page): Locator =>
    page.locator('[data-testid="canvas-frame"]:has(.cf__stamp[data-stamp="awaiting"])');

  async function expectWhole(page: Page, card: Locator, what: string): Promise<void> {
    const canvas = await boxOf(page.getByTestId('canvas'));
    const box = await boxOf(card);
    expect(box.left, `${what}: whole`).toBeGreaterThanOrEqual(canvas.left - 0.5);
    expect(box.right, `${what}: whole`).toBeLessThanOrEqual(canvas.right + 0.5);
    expect(box.top, `${what}: whole`).toBeGreaterThanOrEqual(canvas.top - 0.5);
    expect(box.bottom, `${what}: whole`).toBeLessThanOrEqual(canvas.bottom + 0.5);
    expect(overlaps(box, await boxOf(page.locator('.dc__zoom'))), `${what}: clear of the zoom bar`).toBe(
      false,
    );
  }

  /**
   * Whole inside the canvas, or not overlapping it at all — never a sliver of either (#1527). The opening can't
   * always fit every waiting card above the readable floor at once (the group may simply be wider than the
   * canvas): centring wins there, and a card that loses out is left fully out of view instead of cut at the edge.
   */
  async function expectWholeOrClear(page: Page, card: Locator, what: string): Promise<void> {
    const canvas = await boxOf(page.getByTestId('canvas'));
    const box = await boxOf(card);
    const clear =
      box.right <= canvas.left + 0.5 ||
      box.left >= canvas.right - 0.5 ||
      box.bottom <= canvas.top + 0.5 ||
      box.top >= canvas.bottom - 0.5;
    if (!clear) await expectWhole(page, card, what);
  }

  /** The selected waiting card after «Показать»: whole, clear of the zoom bar, centred, its title still words. */
  async function expectSelectedCentred(page: Page): Promise<Locator> {
    const selected = page.locator('tc-canvas-frame.cf--selected [data-testid="canvas-frame"]');
    await expect(selected).toHaveCount(1);
    await expect(selected.locator('[data-stamp="awaiting"]').first()).toBeVisible();
    await expectWhole(page, selected, 'the selected card');
    const canvas = await boxOf(page.getByTestId('canvas'));
    const card = await boxOf(selected);
    expect(Math.abs((card.left + card.right) / 2 - (canvas.left + canvas.right) / 2), 'centred').toBeLessThan(
      2,
    );
    // The title reads as words: at the floor a frame title is at least the kit's smallest text.
    const titleSize = await selected
      .locator('.cf__title')
      .evaluate((element) => element.getBoundingClientRect().height);
    expect(titleSize).toBeGreaterThanOrEqual(11);
    return selected;
  }

  test('S9b: «Показать» at 1280 with the panel open stays at a readable zoom, centred on the selected card', async ({
    page,
  }) => {
    test.skip(isPhone(page), 'the waiting strip has no corner or details panel on the phone');
    // Both waiting cards sit in two board columns: fitting both would take them under the readable floor.
    const zoom = await showWaiting(page, 1280, 900);
    expect(zoom, 'never below the readable floor').toBeGreaterThanOrEqual(READABLE_PERCENT);
    await expectSelectedCentred(page);
    expect(await titlesUnderCornerOf(page), 'after «Показать» at 1280').toEqual([]);
    await expectAccessible(page, 'Artifacts after «Показать» at 1280');
  });

  test('S9b: «Показать» at 1440 with the panel open settles on the readable floor, centred on the selected card (#1519)', async ({
    page,
  }) => {
    test.skip(isPhone(page), 'the waiting strip has no corner or details panel on the phone');
    // The width the #1516 QA pass checked by hand: the two waiting cards still do not fit above the floor.
    const zoom = await showWaiting(page, 1440, 900);
    expect(zoom, 'at the readable floor').toBeGreaterThanOrEqual(READABLE_PERCENT);
    expect(zoom, 'at the readable floor').toBeLessThanOrEqual(READABLE_PERCENT + 1);
    const selected = await expectSelectedCentred(page);
    // Its neighbours are cut by the canvas edge and may pass under the zoom bar; the selected card's title never does.
    const selectedTitle = (await selected.locator('.cf__title').textContent())?.trim() ?? '';
    expect(await titlesUnderCornerOf(page), 'after «Показать» at 1440').not.toContain(selectedTitle);
    await expectAccessible(page, 'Artifacts after «Показать» at 1440');
  });

  test('S9b: «Показать» fits every waiting card when they fit above the readable zoom, clear of the corner', async ({
    page,
  }) => {
    test.skip(isPhone(page), 'the waiting strip has no corner or details panel on the phone');
    const zoom = await showWaiting(page, 1920, 1200);
    expect(zoom).toBeGreaterThanOrEqual(READABLE_PERCENT);
    expect(await awaitingCards(page).count()).toBeGreaterThan(1);
    for (const card of await awaitingCards(page).all()) {
      await expectWhole(page, card, 'a waiting card at 1920');
    }
    expect(await titlesUnderCornerOf(page), 'after «Показать» at 1920').toEqual([]);
    await expectAccessible(page, 'Artifacts after «Показать» at 1920');
  });

  test('#1523: a board too large to read whole opens on the waiting cards, every title in view at 11 px or more', async ({
    page,
  }) => {
    test.skip(isPhone(page), 'the phone opens on the first card at its own zoom');
    for (const [width, height] of [
      [1000, 800],
      [1280, 800],
      [1440, 900],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`/p/${SLUG}/artifacts`);
      await expect(page.getByTestId('canvas-frame').first()).toBeVisible();
      await settled(page);
      // The opening refits once the corner has a size and then eases there: wait for where it lands.
      const zoomOf = async (): Promise<number> =>
        Number.parseInt((await page.getByTestId('canvas-zoom').textContent()) ?? '', 10);
      await expect
        .poll(zoomOf, { message: `${String(width)}: opens at a readable zoom` })
        .toBeGreaterThanOrEqual(READABLE_PERCENT);
      await expect(page.getByTestId('canvas-lod')).not.toHaveText(ru('canvas.lod.map'));
      // No card is selected, so no details panel narrows the canvas on arrival.
      await expect(page.locator('tc-canvas-details')).toHaveCount(0);
      const canvas = await boxOf(page.getByTestId('canvas'));
      const sizes = await page.locator('[data-testid="canvas-frame"] .cf__title').evaluateAll(
        (titles, frame) =>
          titles.flatMap((title) => {
            const box = title.getBoundingClientRect();
            const inView =
              box.width > 0 &&
              box.right > frame.left &&
              box.left < frame.right &&
              box.bottom > frame.top &&
              box.top < frame.bottom;
            // The rendered size of the title's text: its font size times the board's scale.
            const scale = box.height / (title as HTMLElement).offsetHeight;
            return inView ? [Number.parseFloat(getComputedStyle(title).fontSize) * scale] : [];
          }),
        canvas,
      );
      expect(sizes.length, `${String(width)}: titles in view`).toBeGreaterThan(0);
      for (const size of sizes) {
        expect(size, `${String(width)}: a title in view on screen`).toBeGreaterThanOrEqual(11 - 0.01);
      }
      // #1527: every waiting card whole inside the canvas or entirely out of it — never a sliver straddling the
      // edge, which `toBeInViewport()`'s default ratio (any overlap counts) missed at the canvas edge at 1000 px.
      // The group does not always fit the canvas whole above the readable floor; the card that loses out is left
      // out of view rather than cut.
      for (const card of await awaitingCards(page).all()) {
        await expectWholeOrClear(page, card, `${String(width)}: a waiting card`);
      }
    }
  });

  test('S9b: zoomed out to «Карта», a card’s number, title and stamp stay inside its border', async ({
    page,
  }) => {
    test.skip(isPhone(page), 'the zoom bar is the desktop corner');
    await showWaiting(page, 1280, 900);
    const zoomOut = page.locator('.dc__zoom').getByRole('button', { name: ru('canvas.zoomOut') });
    for (let step = 0; step < 2; step += 1) {
      await zoomOut.click();
    }
    await expect(page.getByTestId('canvas-lod')).toHaveText(ru('canvas.lod.map'));
    await page.waitForTimeout(600);
    const outside = await page.locator('[data-testid="canvas-frame"]').evaluateAll((frames) =>
      frames.flatMap((frame) => {
        const border = frame.getBoundingClientRect();
        return [...frame.querySelectorAll<HTMLElement>('.cf__map > *')]
          .filter((line) => {
            const box = line.getBoundingClientRect();
            return box.right > border.right + 0.5 || box.bottom > border.bottom + 0.5;
          })
          .map((line) => line.textContent?.trim() ?? '');
      }),
    );
    expect(outside).toEqual([]);
  });

  test('S9a: at 320 the project name stays whole, the actions fold into «Ещё», and Artifacts keeps one header row', async ({
    page,
  }) => {
    test.skip(!isPhone(page), 'a phone width');
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(`/p/${SLUG}/board`);
    const name = page.getByTestId('shell-switch-name');
    await expect(name).toHaveText(SLUG);
    await settled(page);
    expect(await clippedIn(page, '[data-testid="shell-switch-name"]'), 'the name is not cut at 320').toEqual(
      [],
    );
    const bar = page.locator('header.shell__bar');
    const more = bar.getByTestId('action-bar-more');
    await expect(more).toBeVisible();
    // #1518 (P2-13): under 360 px the environment mark gives way first, so New task and Commands both stay beside
    // the name; the rest (analytics, find, notices, settings) is in «Ещё».
    await expect(bar.locator('tc-environment-mark')).toBeHidden();
    await expect(bar.getByTestId('new-task-open')).toBeVisible();
    await expect(bar.getByTestId('commands-open')).toBeVisible();
    expect((await boxOf(more)).right).toBeLessThanOrEqual(320);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await expectAccessible(page, 'project top bar at 320');
    await press(more);
    const menu = page.getByRole('menu', { name: ru('ui.moreActions') });
    await expect(menu.getByRole('menuitem', { name: ru('analytics.projectLink') })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await press(bar.getByTestId('commands-open'));
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');

    // Artifacts: title, «Вид» and refresh on one row, also with a filter picked into «Вид»'s label.
    await page.goto(`/p/${SLUG}/artifacts`);
    await expect(page.getByTestId('canvas-frame').first()).toBeVisible();
    await settled(page);
    const header = page.locator('.dc__head').first();
    const oneRow = async (label: string): Promise<void> => {
      const row = await boxOf(header);
      expect(row.bottom - row.top, `one header row at 320, ${label}`).toBeLessThanOrEqual(56);
      expect(row.right, label).toBeLessThanOrEqual(320);
      await expect(header.getByTestId('action-bar-more'), `no «Ещё», ${label}`).toBeHidden();
    };
    await oneRow('no filter');
    expect(
      await clippedIn(page, '[data-testid="shell-switch-name"]'),
      'the name on Artifacts at 320',
    ).toEqual([]);
    await press(header.getByTestId('canvas-view-open'));
    await press(
      page
        .getByRole('menu', { name: ru('canvas.viewMenu.open') })
        .getByRole('menuitemradio', { name: ru('canvas.filter.waiting') }),
    );
    await expect(header.getByTestId('canvas-view-open')).toHaveAccessibleName(
      ru('canvas.viewMenu.active', { filter: ru('canvas.filter.waiting') }),
    );
    await oneRow('a filter picked');
    await expectAccessible(page, 'Artifacts at 320');
  });
});
