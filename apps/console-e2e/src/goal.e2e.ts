import type { Page, Route } from '@playwright/test';
import { LANGUAGES, type GoalDto, type OverviewDto } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { copyIn, ru } from './support/i18n';
import { seed } from './support/stack';
import { switchLanguage } from './support/language';
import { observeRoute, rewriteJson } from './support/route-body';

/**
 * «До цели» (#1324): the goal screen of the fixture repository — its sprint, the epic #90008 (1 of 3 sub-issues
 * done), «Что мешает» in three groups (the owner's questions, #90009 marked `blocked:external`, #90010 blocked by
 * #90009 through GitHub's dependencies), the team's work and «Расхождения» — and the states the spec keys on the
 * answer's `sources` and `complete`, never on zero counts: partly read, the 429 and a failed first read. The page
 * is a section tab after «Доска», a bottom-bar item on the phone, and a line on the overview card.
 */

const GOAL = '/api/v1/projects/team-console/goal';
const OVERVIEW = '/api/v1/overview';
const isPhone = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 900;

/** The stack's own goal answer, read as the page reads it, with `change` applied before the page sees it. */
async function routeGoal(
  page: Page,
  change: (goal: GoalDto) => GoalDto = (goal) => goal,
): Promise<() => GoalDto> {
  let seen: GoalDto | null = null;
  await page.route(
    (url) => url.pathname === GOAL,
    async (route: Route) => {
      await rewriteJson<GoalDto>(route, (goal) => {
        const changed = change(goal);
        seen = changed;
        return changed;
      });
    },
  );
  return () => {
    if (seen === null) {
      throw new Error('the goal was not read');
    }
    return seen;
  };
}

async function openGoal(page: Page): Promise<void> {
  await page.goto('/p/team-console/goal');
  await expect(page.getByRole('heading', { level: 2, name: ru('goal.title') })).toBeVisible();
  await expect(page.getByTestId('goal-loading')).toHaveCount(0);
}

const group = (page: Page, key: 'owner' | 'external' | 'dependency') =>
  page.locator(`[data-testid="goal-group"][data-group="${key}"]`);

test.describe('the goal of a project', () => {
  test.beforeAll(async ({ stack }) => {
    requireLocalStack(stack);
    await seed(stack, ['geeera/team-console']);
  });

  test('a tab after «Доска» opens every block, read from one answer', async ({ page }) => {
    const answer = await routeGoal(page);
    await page.goto('/p/team-console/board');
    const tabs = isPhone(page)
      ? page.locator('nav[tc-tab-bar][bottom] a')
      : page.locator('.space__tabs nav[tc-tab-bar] a');
    await expect(tabs.filter({ hasText: ru('space.goal') })).toBeVisible();
    const labels = (await tabs.allTextContents()).map((label) => label.trim());
    expect(labels.indexOf(ru('space.goal')), 'right after the board').toBe(
      labels.indexOf(ru('space.board')) + 1,
    );
    await tabs.filter({ hasText: ru('space.goal') }).click();
    await expect(page).toHaveURL(/\/p\/team-console\/goal$/);
    await expect(page.getByRole('heading', { level: 2, name: ru('goal.title') })).toBeVisible();
    await expect(page.getByTestId('goal-loading')).toHaveCount(0);
    const goal = answer();

    // The answer the fixture makes: every source read, so every number is exact.
    expect(Object.values(goal.sources).every((source) => source === 'ok')).toBe(true);
    expect(goal.inTheWay.external.items.map((item) => item.number)).toEqual([90009]);
    expect(goal.inTheWay.dependency.items).toEqual([
      expect.objectContaining({ number: 90010, blocker: expect.objectContaining({ number: 90009 }) }),
    ]);

    const inTheWay =
      goal.inTheWay.owner.count + goal.inTheWay.external.count + goal.inTheWay.dependency.count;
    await expect(page.getByTestId('goal-jump-way')).toHaveText(ru('goal.jump.inTheWay', { n: inTheWay }));
    await expect(page.getByTestId('goal-jump-mismatch')).toHaveText(
      ru('goal.jump.mismatches', { n: goal.discrepancies.total }),
    );
    for (const heading of [
      'goal.sprint.title',
      'goal.epics.title',
      'goal.way.title',
      'goal.now.title',
      'goal.next.title',
    ]) {
      await expect(page.getByRole('heading', { level: 3, name: ru(heading) })).toBeVisible();
    }

    const epic = page.getByTestId('goal-epic').filter({ hasText: '#90008' });
    await expect(epic).toContainText('Оплата картой');
    await expect(epic).toContainText(ru('goal.epics.progress', { done: 1, total: 3 }));

    await expect(group(page, 'owner').getByRole('heading', { level: 4 })).toHaveText(
      `${ru('goal.way.owner')} · ${goal.inTheWay.owner.count}`,
    );
    await expect(group(page, 'external')).toContainText('#90009 Ждём ключи платёжного шлюза');
    await expect(group(page, 'dependency').getByTestId('goal-blocker')).toHaveText(
      `${ru('goal.way.blockedBy')} #90009 Ждём ключи платёжного шлюза ${ru('board.opensGitHub')}`,
    );
    const link = group(page, 'external').getByRole('link', { name: /#90009/ });
    await expect(link).toHaveAttribute('href', 'https://github.com/geeera/team-console/issues/90009');
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');

    await expectAccessible(page, 'До цели');

    // The jump link moves focus to the block, not only the scroll.
    await page.getByTestId('goal-jump-way').click();
    await expect(page.getByRole('heading', { level: 3, name: ru('goal.way.title') })).toBeFocused();
  });

  test('Обновить reads again and announces the counts once', async ({ page }) => {
    let reads = 0;
    await routeGoal(page, (goal) => {
      reads += 1;
      return goal;
    });
    await openGoal(page);
    await expect(page.getByTestId('goal-announcement')).toHaveText('');
    await page.getByTestId('goal-refresh').click();
    await expect(page.getByTestId('goal-announcement')).toHaveText(
      /^\s*Обновлено\. Мешает: \d+\. Расхождений: \d+\.\s*$/,
    );
    expect(reads).toBe(2);
  });

  test('partly read: no count stands for a source that failed, and nothing is called clear', async ({
    page,
  }) => {
    await routeGoal(page, (goal) => ({
      ...goal,
      sources: { ...goal.sources, openItems: 'failed' },
      inTheWay: {
        owner: { count: 0, complete: false, items: [] },
        external: { count: 0, complete: false, items: [] },
        dependency: { count: 0, complete: false, items: [] },
      },
      discrepancies: { total: 0, complete: false, items: [] },
    }));
    await openGoal(page);
    await expect(page.getByTestId('goal-stamp')).toContainText(ru('goal.partialTag'));
    await expect(page.getByTestId('goal-jump-way')).toHaveText(
      ru('goal.jump.inTheWay', { n: ru('goal.count.unread') }),
    );
    for (const key of ['owner', 'external', 'dependency'] as const) {
      await expect(group(page, key).getByTestId('goal-group-count')).toHaveText(
        `· ${ru('goal.count.unread')}`,
      );
    }
    await expect(page.getByText(ru('goal.way.none'))).toHaveCount(0);
    await expect(page.getByTestId('goal-mismatch-none')).toHaveCount(0);
    await expect(page.getByTestId('goal-mismatch-partial')).toHaveText(ru('goal.mismatch.partial'));
    await expectAccessible(page, 'До цели, прочитано не всё');
  });

  test('a failed first read offers Повторить, and the screen comes back with focus on its heading', async ({
    page,
  }) => {
    let failing = true;
    await page.route(
      (url) => url.pathname === GOAL,
      async (route) => {
        if (failing) {
          await route.fulfill({ status: 500, json: { error: 'internal' } });
          return;
        }
        await route.fallback();
      },
    );
    await page.goto('/p/team-console/goal');
    const error = page.getByTestId('goal-error');
    await expect(error).toHaveAttribute('data-failure', 'error');
    await expect(error).toContainText(ru('goal.error.unavailable.title'));
    await expectAccessible(page, 'До цели, ошибка');
    failing = false;
    await error.getByRole('button').click();
    await expect(page.getByTestId('goal-way')).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: ru('goal.title') })).toBeFocused();
  });

  test('a 429 says when it tries again', async ({ page }) => {
    await page.route(
      (url) => url.pathname === GOAL,
      (route) =>
        route.fulfill({
          status: 429,
          headers: { 'retry-after': '120' },
          json: { error: 'github-rate-limit' },
        }),
    );
    await page.goto('/p/team-console/goal');
    const error = page.getByTestId('goal-error');
    await expect(error).toHaveAttribute('data-failure', 'rate-limited');
    await expect(error).toContainText(ru('goal.error.rate-limited.title'));
    await expect(error).toContainText(/Попробуем снова в \d{2}:\d{2}\./);
  });

  // #1649: a «Next» row whose chip left the title a sliver cut it to «project Nee…» (es); short of room the chip
  // goes under the title, so no title of the fixture is clamped.
  for (const lang of ['es', 'de', 'ru'] as const) {
    test(`no title in «Next» is cut on the phone, and each chip keeps one gap under it (${lang})`, async ({
      page,
    }, testInfo) => {
      test.skip(testInfo.project.name !== 'iphone', 'the narrow row is the phone layout');
      if (lang !== 'ru') {
        await page.goto('/settings');
        await switchLanguage(page, lang);
      }
      await page.goto('/p/team-console/goal');
      const rows = page.getByTestId('goal-next-item');
      await expect(rows.first()).toBeVisible();
      const cut = await rows
        .locator('.gi__title')
        .evaluateAll((titles) =>
          titles
            .filter((title) => title.scrollHeight > title.clientHeight + 1)
            .map(
              (title) =>
                `«${title.textContent?.trim()}» in ${Math.round(title.getBoundingClientRect().width)} px`,
            ),
        );
      expect(cut, 'titles cut in «Next»').toEqual([]);
      // The chip under a title: the same gap under the title's last line in every row, and clear of the line below.
      const rowGaps = await rows.evaluateAll((items) =>
        items.map((row) => {
          const title = row.querySelector('.gi__title')?.getBoundingClientRect();
          const chip = row.querySelector('tc-chip')?.getBoundingClientRect();
          const box = row.getBoundingClientRect();
          return {
            above: Math.round((chip?.top ?? 0) - (title?.bottom ?? 0)),
            below: Math.round(box.bottom - (chip?.bottom ?? 0)),
          };
        }),
      );
      const above = rowGaps.map((gap) => gap.above);
      expect(
        Math.max(...above) - Math.min(...above),
        `gaps above the chips ${above.join(', ')} px`,
      ).toBeLessThanOrEqual(1);
      for (const gap of rowGaps) {
        expect(gap.above).toBeGreaterThanOrEqual(4);
        expect(gap.below, 'room between a chip and the line below it').toBeGreaterThanOrEqual(8);
      }
    });
  }

  test('on the phone the heading takes focus on arrival and the bottom bar keeps one line in every language', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'iphone', 'the bottom bar is the phone layout');
    await openGoal(page);
    await expect(page.getByRole('heading', { level: 2, name: ru('goal.title') })).toBeFocused();
    const bar = page.locator('nav[tc-tab-bar][bottom]');
    for (const lang of LANGUAGES) {
      if (lang !== 'ru') {
        await page.goto('/settings');
        await switchLanguage(page, lang);
      }
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await page.goto('/p/team-console/goal');
        await expect(bar.getByRole('link', { name: copyIn(lang)('space.goal') })).toBeVisible();
        const tops = await bar.locator('a').evaluateAll((links) =>
          links.map((link) => {
            // The label's text only: the icon sits on its own row above it by design.
            const lines = new Set<number>();
            for (const node of Array.from(link.childNodes)) {
              if (node.nodeType !== Node.TEXT_NODE || (node.textContent ?? '').trim() === '') {
                continue;
              }
              const range = document.createRange();
              range.selectNodeContents(node);
              for (const rect of Array.from(range.getClientRects())) {
                if (rect.width > 0 && rect.height > 0) {
                  lines.add(Math.round(rect.top + rect.height / 2));
                }
              }
            }
            return { label: link.textContent?.trim() ?? '', lines: lines.size };
          }),
        );
        expect(
          tops.filter((tab) => tab.lines > 1),
          `${lang} at ${width} px: no tab label wraps`,
        ).toEqual([]);
      }
    }
  });
});

test.describe('the overview card', () => {
  test.beforeAll(async ({ stack }) => {
    requireLocalStack(stack);
    await seed(stack, ['geeera/team-console']);
  });

  test('says what is in the way from the overview answer and opens «До цели»', async ({ page }) => {
    let overview: OverviewDto | null = null;
    await page.route(
      (url) => url.pathname === OVERVIEW,
      async (route) => {
        await observeRoute(route, (fetched) => {
          overview = fetched.json<OverviewDto>();
        });
      },
    );
    await page.goto('/overview');
    const line = page.getByTestId('overview-goal');
    await expect(line).toBeVisible();
    const row = (overview as OverviewDto | null)?.projects.find((project) => project.slug === 'team-console');
    const goal = row?.kind === 'read' ? row.goal : null;
    expect(goal, 'the overview reads the goal line for a GitHub project').not.toBeNull();
    const text =
      goal === null || goal === undefined
        ? ru('goal.overview.plain')
        : goal.inTheWay === 0
          ? ru(goal.complete ? 'goal.overview.clear' : 'goal.overview.unread')
          : ru(goal.complete ? 'goal.overview.line' : 'goal.overview.lineAtLeast', { n: goal.inTheWay });
    await expect(line).toHaveText(text);
    await expect(line).toHaveAccessibleName(ru('goal.overview.aria', { name: row?.name ?? '', line: text }));
    await expectAccessible(page, 'All projects with the goal line');
    await line.click();
    await expect(page).toHaveURL(/\/p\/team-console\/goal$/);
    await expect(page.getByRole('heading', { level: 2, name: ru('goal.title') })).toBeVisible();
  });
});
