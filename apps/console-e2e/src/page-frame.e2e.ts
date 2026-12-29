import type { Locator, Page } from '@playwright/test';
import { seedConsoleProjects } from './support/console-project';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { settled } from './support/motion';
import { enrolRunner } from './support/runner';
import { apiClient } from './support/stack';

/**
 * The one page frame (#1423 S2; UX audit A1–A3, acceptance §6). At 1440 and 1920 every sidebar destination and every
 * Settings screen lays its content in one `.tc-page` as wide as the shell's main column, up to the page width its
 * kind picks (`--page-w-full`, or `--page-w-wide` 1280 for Settings and the decision log), so the header's actions and
 * the content share one right edge, `main.right − --pad-x`. Inside the frame the reading measure caps text only (the
 * Needs-you lead monitor spans the frame, its words do not), and a collection of tiles fills the frame with as many
 * columns as fit. Axe at 1920 on each, since the a11y suite scans at 1440.
 */
const SLUG = 'team-console';
const PAD_X = 32;
const WIDE = 1280;
const HEIGHT = 1000;
/** `--grid-min-tile`. */
const TILE_MIN = 288;

interface Screen {
  readonly path: string;
  /** Visible once the screen has its data. */
  readonly ready: string;
  readonly width: 'full' | 'wide';
  /** The header's right-aligned actions or meta, when the screen has one. */
  readonly actions?: string;
}

const OVERVIEW: Screen = { path: '/overview', ready: '[data-testid="overview-list"]', width: 'full' };
const NEEDS_YOU: Screen = {
  path: '/needs-you',
  // The console projects have no questions: «Всё отвечено» stands where the lead would (#1423 C1).
  ready: '[data-testid="lead"], [data-testid="caught-up"]',
  width: 'full',
  actions: '[data-testid="new-task-open"]',
};

const TEAM: Screen = {
  path: `/settings/projects/${SLUG}/team`,
  ready: '[data-testid="team-title"]',
  width: 'wide',
};
const RUNNERS: Screen = {
  path: '/settings/runners',
  ready: '[data-testid="runners-machines"]',
  width: 'wide',
  actions: '.runners__section-actions',
};
const SCREENS: readonly Screen[] = [
  OVERVIEW,
  NEEDS_YOU,
  { path: '/notices', ready: 'h1.tc-page__title', width: 'full' },
  { path: '/decisions', ready: '.log-head', width: 'wide', actions: '.log-head__updated' },
  { path: '/limits', ready: '.panel__head', width: 'full', actions: '.panel__refresh' },
  { path: '/settings', ready: '[data-testid="app-section"]', width: 'wide' },
  { path: `/settings/projects/${SLUG}`, ready: '[data-testid="team-entry"]', width: 'wide' },
  TEAM,
  { path: `/settings/projects/${SLUG}/actions`, ready: '[data-testid="actions-page"]', width: 'wide' },
  RUNNERS,
];

interface Box {
  readonly left: number;
  readonly right: number;
  readonly width: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error(`${String(locator)} has no box`);
  }
  return { left: Math.round(box.x), right: Math.round(box.x + box.width), width: Math.round(box.width) };
}

async function open(page: Page, screen: Screen, width: number): Promise<{ main: Box; frame: Box }> {
  await page.setViewportSize({ width, height: HEIGHT });
  await page.goto(screen.path);
  await expect(page.locator(screen.ready).first()).toBeVisible();
  await settled(page);
  const [main, frame] = await Promise.all([
    boxOf(page.locator('main')),
    boxOf(page.locator('.tc-page').first()),
  ]);
  return { main, frame };
}

test.describe('the one page frame (#1423 S2)', () => {
  test.beforeAll(async ({ stack }, info) => {
    requireLocalStack(stack);
    await seedConsoleProjects(stack, info.workerIndex, {
      repos: [`geeera/${SLUG}`, 'geeera/private-product'],
    });
    const api = await apiClient(stack);
    try {
      await enrolRunner(api, 'all');
    } finally {
      await api.dispose();
    }
  });

  test.beforeEach(async ({ page }) => {
    test.skip((page.viewportSize()?.width ?? 0) < 900, 'the frame from 900 px: the desktop project');
  });

  for (const screen of SCREENS) {
    test(`${screen.path}: the frame is the main column at 1440 and 1920 (${screen.width}), content and actions end at its edge`, async ({
      page,
    }) => {
      for (const width of [1440, 1920]) {
        const { main, frame } = await open(page, screen, width);
        expect(frame.left, `${screen.path} left at ${width}`).toBe(main.left);
        // A wide page caps at 1280 from about 1600 px; at 1440 every kind fills the 1184 px main.
        const expectedWidth = screen.width === 'wide' ? Math.min(main.width, WIDE) : main.width;
        expect(frame.width, `${screen.path} width at ${width}`).toBe(expectedWidth);
        if (screen.actions !== undefined) {
          const actions = await boxOf(page.locator(screen.actions).first());
          expect(
            Math.abs(actions.right - (frame.right - PAD_X)),
            `${screen.path} actions edge at ${width}`,
          ).toBeLessThanOrEqual(1);
        }
      }
      await expectAccessible(page, `${screen.path} at 1920`);
    });
  }

  test('All projects: tiles fill the frame, up to three across at 1440 and five at 1920; a short row stretches to the edge (#1145 X8)', async ({
    page,
  }) => {
    for (const [width, fit] of [
      [1440, 3],
      [1920, 5],
    ] as const) {
      const { frame } = await open(page, OVERVIEW, width);
      const grid = page.getByTestId('overview-list');
      const gridBox = await boxOf(grid);
      expect(gridBox.right, `grid edge at ${width}`).toBe(frame.right - PAD_X);
      const tiles = grid.locator(':scope > li');
      const count = await tiles.count();
      expect(count, 'the seeded projects').toBeGreaterThan(0);
      // `auto-fit` collapses the tracks no tile fills, so a first row shorter than the fit still ends at the edge.
      const inFirstRow = Math.min(count, fit);
      const first = await boxOf(tiles.first());
      const last = await boxOf(tiles.nth(inFirstRow - 1));
      expect(first.left, `first tile at ${width}`).toBe(gridBox.left);
      expect(last.right, `last tile of the first row at ${width}`).toBe(gridBox.right);
      expect(first.width, `a tile at ${width}`).toBeGreaterThanOrEqual(TILE_MIN);
      if (count > fit) {
        expect((await boxOf(tiles.nth(fit))).left, `the second row at ${width}`).toBe(gridBox.left);
      }
    }
  });

  test('Settings › Runners and Team at 1440 and 1920: a prose note reads at the measure, not across the wide frame', async ({
    page,
  }) => {
    for (const [screen, note] of [
      [RUNNERS, `[data-testid="runners-policy-note"]`],
      [TEAM, `[data-testid="schedule"] .schedule__lead`],
      // #1435: the Team subscription note, a sibling prose block in the same schedule section.
      [TEAM, `[data-testid="schedule"] .schedule__risk`],
    ] as const) {
      for (const width of [1440, 1920]) {
        const { frame } = await open(page, screen, width);
        if (width === 1920) {
          // At 1440 a wide page still fills the main column; the 1280 cap starts from about 1600 px.
          expect(frame.width, `${screen.path} is the wide frame at ${width}`).toBe(WIDE);
        }
        const prose = page.locator(note).first();
        await expect(prose).toBeVisible();
        const { measure, ownMeasure } = await prose.evaluate((el) => {
          // `--measure` (68ch) resolved in the prose's own font: a probe child inherits it.
          const probe = document.createElement('span');
          probe.style.cssText = 'display:block;position:absolute;visibility:hidden;width:var(--measure)';
          el.append(probe);
          const own = probe.getBoundingClientRect().width;
          probe.remove();
          return { measure: parseFloat(getComputedStyle(el).maxWidth), ownMeasure: own };
        });
        const box = await boxOf(prose);
        // #1649: was "under 720 px". From 1700 px the body type is 19 px (ADR 0017), so 68 characters of Plex are
        // 748–775 px there: the claim is the kit's measure in the prose's own type, well inside the frame's column.
        expect(Math.abs(measure - ownMeasure), `${note} reads at --measure at ${width}`).toBeLessThan(1);
        expect(measure, `${note} max-width at ${width}`).toBeLessThan((frame.width - 2 * PAD_X) * 0.7);
        expect(box.width, `${note} width at ${width}`).toBeLessThanOrEqual(Math.ceil(measure));
      }
    }
  });

  test('Needs you caught up: the panel spans the frame; only its words keep the reading measure (#1423 C1)', async ({
    page,
  }) => {
    const { frame } = await open(page, NEEDS_YOU, 1440);
    const panel = await boxOf(page.getByTestId('caught-up'));
    const teams = await boxOf(page.getByTestId('caught-up-teams'));
    const titleLocator = page.getByTestId('caught-up').locator('.tc-state-block__title');
    const title = await boxOf(titleLocator);
    const measure = await titleLocator.evaluate((element) => parseFloat(getComputedStyle(element).maxWidth));
    expect(panel.left).toBe(frame.left + PAD_X);
    expect(panel.right).toBe(frame.right - PAD_X);
    // The teams list is context, as wide as the column; the title stops at the measure.
    expect(teams.right).toBe(frame.right - PAD_X);
    expect(measure, 'the title is capped').toBeLessThan(panel.width);
    expect(title.width).toBeLessThanOrEqual(Math.ceil(measure));
  });
});
