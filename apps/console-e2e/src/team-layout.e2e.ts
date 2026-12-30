import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { settled } from './support/motion';
import { scrollPageTo, scrollSettled } from './support/section-index';
import { seed } from './support/stack';
import { switchLanguage } from './support/language';
import { switchToConsoleTracker } from './support/tracker-seed';

/**
 * Settings › Команда, compact (#1423 S4a; UX audit B1/D6, decisions O3/O4, acceptance §6). With the default team
 * the page stays near two screens tall at 1440 (#1649: a little over, for room in each role), its sections and the sticky section index share the wide frame's
 * content edge, the caps are one matrix, and on a 375 px phone nothing scrolls sideways. `TC_SHOTS_DIR` keeps a
 * full-page capture of each width for the owner's before/after.
 */
const SLUG = 'team-console';
const URL = `/settings/projects/${SLUG}/team`;
const PAD_X = 32;
const SHOTS = process.env['TC_SHOTS_DIR'] ?? '';

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error(`${String(locator)} has no box`);
  }
  return { left: Math.round(box.x), right: Math.round(box.x + box.width), top: Math.round(box.y) };
}

async function openTeam(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto(URL);
  await expect(page.getByRole('heading', { level: 1, name: ru('teamConfig.title') })).toBeVisible();
  await expect(page.getByTestId('role-dev')).toBeVisible();
  await expect(page.getByTestId('schedule')).toBeVisible();
  await settled(page);
}

async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === '') {
    return;
  }
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}

async function scrollHeightOf(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollHeight);
}

async function hasSidewaysScroll(page: Page): Promise<boolean> {
  return page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll<HTMLElement>('.tc-page-scroll')].some(
      (element) => element.scrollWidth > element.clientWidth + 1,
    ),
  );
}

test.beforeEach(async ({ stack }, testInfo) => {
  requireLocalStack(stack);
  await seed(stack, [`geeera/${SLUG}`]);
  await switchToConsoleTracker(testInfo.workerIndex, SLUG, 'TC');
});

test.describe('desktop', () => {
  test.beforeEach(async ({ page }) => {
    test.skip((page.viewportSize()?.width ?? 0) < 900, 'the wide frame: the desktop project');
  });

  test('at 1440 the default team keeps its height; sections, index and frame share one content edge', async ({
    page,
  }) => {
    await openTeam(page, 1440, 900);
    const height = await scrollHeightOf(page);
    await shoot(page, 'team-1440');
    // #1649 gave every role 8 px above and below, so the default team no longer fits two screens (1800 px). The
    // limit guards the layout and holds on Linux, where CI runs: the tallest of ru, de and es on a Mac after that
    // change (1975 px, de and es), plus the 4.5 % Linux adds (1822 against 1743 before), plus 5 % of room.
    expect(height, `scrollHeight ${height} at 1440 × 900`).toBeLessThanOrEqual(2167);

    const frame = await boxOf(page.locator('.tc-page').first());
    const main = await boxOf(page.locator('main'));
    expect(frame.left).toBe(main.left);
    expect(frame.right).toBe(main.right);
    // Every section ends at the frame's content edge, not at a reading column.
    for (const name of ['preset', 'access', 'roles', 'limits', 'rules']) {
      const section = await boxOf(page.getByTestId(`section-${name}`));
      expect(Math.abs(section.right - (frame.right - PAD_X)), `section ${name} edge`).toBeLessThanOrEqual(1);
    }
    // The section index sits in the label column, left of the sections, from 1280 px.
    const index = page.getByTestId('team-index');
    await expect(index).toBeVisible();
    const indexBox = await boxOf(index);
    const roles = await boxOf(page.getByTestId('section-roles'));
    expect(indexBox.left).toBe(frame.left + PAD_X);
    expect(indexBox.right).toBeLessThan(roles.left);
    await expectAccessible(page, 'Settings › Team, compact at 1440');
  });

  test('a role is one line in a wide frame: name, switch, model and limits share a row in Tab order', async ({
    page,
  }) => {
    await openTeam(page, 1440, 900);
    const row = page.getByTestId('role-dev');
    const [name, model, limits, toggle] = await Promise.all([
      boxOf(row.locator('.role-row__title')),
      boxOf(row.getByTestId('role-model')),
      boxOf(row.getByTestId('role-limits')),
      boxOf(row.getByRole('switch')),
    ]);
    for (const box of [model, limits, toggle]) {
      expect(Math.abs(box.top - name.top)).toBeLessThanOrEqual(12);
    }
    // Left to right in the DOM's order, so Tab moves the way the eye reads.
    expect(name.right).toBeLessThanOrEqual(toggle.left);
    expect(toggle.right).toBeLessThanOrEqual(model.left);
    expect(model.right).toBeLessThanOrEqual(limits.left);
    // Fixed columns: every row's model starts at the same x.
    const other = await boxOf(page.getByTestId('role-security').getByTestId('role-model'));
    expect(other.left).toBe(model.left);
  });

  test('the caps are one matrix: three modes by two numbers, each cell named by its row and column', async ({
    page,
  }) => {
    await openTeam(page, 1440, 900);
    const rules = page.getByTestId('section-toggle-rules');
    if ((await rules.getAttribute('aria-expanded')) === 'false') {
      await rules.click();
    }
    const matrix = page.getByTestId('caps-matrix');
    await expect(matrix).toBeVisible();
    await shoot(page, 'team-1440-rules');
    await expect(matrix.getByRole('rowheader')).toHaveCount(3);
    await expect(matrix.getByRole('columnheader')).toHaveCount(2);
    const cell = matrix.getByTestId('input-caps.normal.dev_tasks');
    await expect(cell).toHaveAccessibleName(
      `${ru('teamConfig.rules.caps.normal')}: ${ru('teamConfig.field.caps.dev_tasks')}`,
    );
    await cell.fill('11');
    await expect(cell).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('save-bar-review')).toHaveAttribute('aria-disabled', 'true');
  });

  test('the index unfolds and focuses the section it names, and marks the one being read', async ({
    page,
  }) => {
    await openTeam(page, 1440, 900);
    const index = page.getByTestId('team-index');
    const entry = (section: string) => index.getByRole('link', { name: ru(`teamConfig.section.${section}`) });
    const current = index.locator('[aria-current="location"]');
    // #1423 S4b: at the top, and 200 px down, Набор is the section being read.
    await expect(current).toHaveCount(1);
    await expect(entry('preset')).toHaveAttribute('aria-current', 'location');
    await scrollPageTo(page, 200);
    await expect(entry('preset')).toHaveAttribute('aria-current', 'location');
    await scrollPageTo(page, 0);

    const toggle = page.getByTestId('section-toggle-limits');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await entry('limits').click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(toggle).toBeFocused();
    await expect(page.getByTestId('input-budget.monthly_usd')).toBeVisible();
    await scrollSettled(page);
    // The pick holds through its own jump; the jump leaves room above the toggle for its focus ring.
    await expect(entry('limits')).toHaveAttribute('aria-current', 'location');
    await expect(current).toHaveCount(1);
    // The document scrolls on a wide screen: the room is measured from the viewport's top.
    expect((await boxOf(toggle)).top, 'room above the toggle').toBeGreaterThanOrEqual(16);

    // Back to the first section by its link, then the owner scrolls to the end: the last section is read.
    await entry('preset').click();
    await expect(page.getByTestId('section-toggle-preset')).toBeFocused();
    await scrollSettled(page);
    await expect(entry('preset')).toHaveAttribute('aria-current', 'location');
    await scrollPageTo(page, 'end');
    await expect(entry('rules')).toHaveAttribute('aria-current', 'location');
  });

  test('between 1280 and 1366 a role’s glyph stays on its name’s line (#1423 S4b)', async ({ page }) => {
    for (const width of [1280, 1366]) {
      await openTeam(page, width, 900);
      const rows = page.locator('tc-role-row');
      expect(await rows.count()).toBeGreaterThan(0);
      for (const row of await rows.all()) {
        const role = await row.getAttribute('data-testid');
        const glyph = await row.getByTestId('role-glyph').boundingBox();
        const title = await row.locator('.role-row__title').boundingBox();
        if (glyph === null || title === null || glyph.width === 0) {
          continue;
        }
        expect(glyph.y, `${role} glyph at ${width}`).toBeGreaterThanOrEqual(title.y - 8);
        expect(glyph.y + glyph.height, `${role} glyph at ${width}`).toBeLessThanOrEqual(
          title.y + title.height + 8,
        );
        expect(glyph.x + glyph.width, `${role} glyph left of its name at ${width}`).toBeLessThanOrEqual(
          title.x,
        );
      }
    }
  });

  // #1649: a role's limits read as one line in ru, de and es (de wrapped all 14 rows into two-line buttons that
  // almost touched the row lines), and they add no height to a row in any of them.
  for (const lang of ['ru', 'de', 'es'] as const) {
    test(`at 1440 every role's limits fit one line and add no row height (${lang})`, async ({ page }) => {
      if (lang !== 'ru') {
        await page.goto('/settings');
        await switchLanguage(page, lang);
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(URL);
      await expect(page.getByTestId('role-dev')).toBeVisible();
      await expect(page.getByTestId('schedule')).toBeVisible();
      await settled(page);
      await shoot(page, `team-1440-${lang}`);
      const wrapped = await page.locator('tc-role-row [data-testid="role-limits"]').evaluateAll((buttons) =>
        buttons.flatMap((button) => {
          const text = button.querySelector('span');
          if (text === null) {
            return [];
          }
          const range = document.createRange();
          range.selectNodeContents(text);
          const tops = Array.from(range.getClientRects(), (rect) => rect.top);
          // Parts of one line share a top within a pixel or two; a second line sits a line height lower.
          return Math.max(...tops) - Math.min(...tops) > 4
            ? [`${button.closest('tc-role-row')?.getAttribute('data-testid')}: «${text.textContent?.trim()}»`]
            : [];
        }),
      );
      expect(wrapped, 'limits on more than one line').toEqual([]);
      // A button never meets its row's lines: one step of space above and below it, also if a language wraps it.
      const touching = await page.locator('tc-role-row').evaluateAll((rows) =>
        rows.flatMap((row) => {
          const button = row.querySelector('[data-testid="role-limits"]')?.getBoundingClientRect();
          const box = row.getBoundingClientRect();
          return button !== undefined && Math.min(button.top - box.top, box.bottom - button.bottom) < 4
            ? [row.getAttribute('data-testid') ?? '']
            : [];
        }),
      );
      expect(touching, 'limits buttons touching their row').toEqual([]);
      // The page height is checked in ru above (the other sections' copy differs by language); here the limits must
      // add no height: a row is its name and reason, the switch or the model, plus its padding, never taller for its
      // limits.
      // (It was 40 px a row before #1649 gave every row 8 px above and below; the limits rule is the same.)
      const tall = await page.locator('tc-role-row').evaluateAll((rows) =>
        rows.flatMap((row) => {
          const parts = [
            '.role-row__name',
            '.role-row__reason',
            '[role="switch"]',
            '[data-testid="role-model"]',
          ].flatMap((selector) => {
            const element = row.querySelector(selector);
            return element === null ? [] : [element.getBoundingClientRect()];
          });
          const content = Math.max(...parts.map((b) => b.bottom)) - Math.min(...parts.map((b) => b.top));
          const style = getComputedStyle(row);
          const frame =
            parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + parseFloat(style.borderTopWidth);
          const height = row.getBoundingClientRect().height;
          return height > content + frame + 0.5
            ? [`${row.getAttribute('data-testid')}: ${Math.round(height)} px for ${Math.round(content)} px`]
            : [];
        }),
      );
      expect(tall, 'rows taller than their name and reason').toEqual([]);
    });
  }

  // #1649: rows had been tightened until their text touched the lines between them, and the switch sat 4 px above
  // the model and limits beside it.
  for (const lang of ['ru', 'de'] as const) {
    test(`at 1440 every role has room above and below, and its cells share one centre line (${lang})`, async ({
      page,
    }) => {
      if (lang !== 'ru') {
        await page.goto('/settings');
        await switchLanguage(page, lang);
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(URL);
      await expect(page.getByTestId('role-dev')).toBeVisible();
      await settled(page);
      const rows = await page.locator('tc-role-row').evaluateAll((items) =>
        items.map((row) => {
          const box = row.getBoundingClientRect();
          const boxOfAll = (selectors: string[]) => {
            const boxes = selectors.flatMap((selector) => {
              const element = row.querySelector(selector);
              return element === null ? [] : [element.getBoundingClientRect()];
            });
            return boxes.length === 0
              ? null
              : {
                  top: Math.min(...boxes.map((b) => b.top)),
                  bottom: Math.max(...boxes.map((b) => b.bottom)),
                };
          };
          const cells = [
            boxOfAll(['.role-row__name', '.role-row__reason']),
            boxOfAll(['[role="switch"]', '[data-testid="role-state"]']),
            boxOfAll(['[data-testid="role-model"]']),
            boxOfAll(['[data-testid="role-limits"]']),
          ].filter((cell) => cell !== null);
          const centres = cells.map((cell) => (cell.top + cell.bottom) / 2);
          return {
            role: row.getAttribute('data-testid') ?? '',
            above: Math.min(...cells.map((cell) => cell.top)) - box.top,
            below: box.bottom - Math.max(...cells.map((cell) => cell.bottom)),
            spread: Math.max(...centres) - Math.min(...centres),
          };
        }),
      );
      expect(rows.length).toBeGreaterThan(0);
      const cramped = rows.filter((row) => row.above < 8 - 0.5 || row.below < 8 - 0.5);
      expect(cramped, 'rows with less than 8 px above or below their content').toEqual([]);
      const uneven = rows.filter((row) => row.spread > 1);
      expect(uneven, 'rows whose cells are not centred on one line').toEqual([]);
    });
  }

  test('at 1920 the wide frame holds the same layout', async ({ page }) => {
    await openTeam(page, 1920, 1080);
    await shoot(page, 'team-1920');
    const frame = await boxOf(page.locator('.tc-page').first());
    const roles = await boxOf(page.getByTestId('section-roles'));
    expect(Math.abs(roles.right - (frame.right - PAD_X))).toBeLessThanOrEqual(1);
    // As at 1440: 2182 px on a Mac after #1649 (ru, the tallest of ru, de and es), plus 4.5 % for Linux, plus 5 %.
    expect(await scrollHeightOf(page)).toBeLessThanOrEqual(2394);
  });
});

test('on a 375 px phone the index is gone, the sections fold and nothing scrolls sideways', async ({
  page,
}, testInfo) => {
  test.skip(!testInfo.project.name.startsWith('iphone'), 'the phone project');
  await openTeam(page, 375, 812);
  await expect(page.getByTestId('team-index')).toBeHidden();
  await shoot(page, 'team-375');
  for (const name of ['access', 'limits', 'rules']) {
    const toggle = page.getByTestId(`section-toggle-${name}`);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  }
  const matrix = page.getByTestId('caps-matrix');
  await expect(matrix).toBeVisible();
  await shoot(page, 'team-375-open');
  expect(await hasSidewaysScroll(page)).toBe(false);
  // The section clips what overflows it, so the matrix itself must fit, not just the page.
  const fits = await matrix.evaluate((table) => {
    const section = table.closest('.team-section');
    return section !== null && table.getBoundingClientRect().right <= section.getBoundingClientRect().right;
  });
  expect(fits, 'the caps matrix fits its section').toBe(true);
  await expectAccessible(page, 'Settings › Team, phone, unfolded');
});
