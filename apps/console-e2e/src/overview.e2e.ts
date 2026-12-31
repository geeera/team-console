import type { Locator, Page } from '@playwright/test';
import type { NeedsYouDto, OverviewDto, SprintDto } from '@shared/contracts';
import { contextDay } from './support/dates';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { tokenPx } from './support/geometry';
import { ru } from './support/i18n';
import { switchLanguage } from './support/language';
import { apiClient, seed, seedFakeRunLog } from './support/stack';
import { rewriteJson } from './support/route-body';
import { controlPxFor, EPSILON_PX, meetsMinTap } from './support/tap-target';

/**
 * All projects (#27): one tile per active project from one request — team state, sprint and demo day, done / total
 * as the board counts it, what waits for the owner — a failing project confined to its tile, and a tile that opens
 * the project's board, by pointer and by keyboard.
 */

const OVERVIEW = '/api/v1/overview';

const tileOf = (page: Page, slug: string): Locator =>
  page.locator(`[data-testid="overview-row"][data-project="${slug}"]`);

async function openOverview(page: Page): Promise<void> {
  await page.goto('/overview');
  await expect(page.getByRole('heading', { level: 1, name: ru('overview.title') })).toBeVisible();
  await expect(page.getByTestId('overview-row')).toHaveCount(2);
}

test.describe('with two active projects', () => {
  test.beforeAll(async ({ stack }) => {
    requireLocalStack(stack);
    await seed(stack, ['geeera/team-console', 'geeera/private-product']);
  });

  test('one tile per project with its numbers from a single request; the tile opens the board', async ({
    page,
    request,
  }) => {
    const overviewCalls: string[] = [];
    page.on('request', (sent) => {
      if (new URL(sent.url()).pathname === OVERVIEW) {
        overviewCalls.push(sent.method());
      }
    });
    await openOverview(page);
    expect(overviewCalls).toEqual(['GET']);
    await expect(page.getByTestId('count')).toHaveText(ru('overview.count.few', { n: 2 }));

    // The numbers the board and Needs you show for the same repository.
    const sprint = (await (await request.get('/api/v1/projects/team-console/sprint')).json()) as SprintDto;
    const needsYou = (await (await request.get('/api/v1/needs-you')).json()) as NeedsYouDto;
    const waiting = needsYou.items.filter((item) => item.project.slug === 'team-console').length;
    expect(sprint.milestone, 'the fixture repository has a current sprint').not.toBeNull();

    const tc = tileOf(page, 'team-console');
    await expect(tc).toHaveAttribute('href', '/p/team-console/board');
    await expect(tc.getByTestId('team')).toHaveText(ru('overview.team.running'));
    await expect(tc.getByTestId('sprint')).toContainText(sprint.milestone?.title ?? '');
    await expect(tc.getByTestId('progress')).toHaveText(
      ru('overview.done', { done: sprint.shipped, total: sprint.planned }),
    );
    // The count with its words (#275 §7.10); ru plural for the seeded count.
    await expect(tc.getByTestId('needs-you')).toHaveText(new RegExp(`^${waiting} жд(ёт|ут) вас$`));

    // No sprint, nothing waiting and project.yml without reviewer_logins: a quiet project that needs setup.
    const pp = tileOf(page, 'private-product');
    await expect(pp.getByTestId('sprint')).toHaveText(ru('overview.noSprint'));
    await expect(pp.getByTestId('setup')).toHaveText(ru('overview.setup'));
    // #1423 S9a (B4): the setup it needs stands in the card's header with the status chips, never «В работе» there.
    await expect(pp.locator('.ov__top').getByTestId('setup')).toBeVisible();
    await expect(pp.getByText(ru('overview.team.running'), { exact: true })).toHaveCount(0);
    await expect(pp.getByTestId('needs-you')).toHaveCount(0);

    // #1547 P1-4 (amended #1591/#1592): «Нужна настройка» opens the owner checklist setupUrl names, straight on
    // GitHub, not the board the rest of the card links to. The link sits beside `overview-row`, not inside it (a
    // link holds no link), so it is reached from the card.
    const ppCard = page.locator('[data-card-slug="private-product"]');
    const ppSetup = ppCard.getByTestId('overview-setup');
    await expect(ppSetup).toHaveAccessibleName(
      `${ru('settings.setup.openSetup')} ${ru('push.arrive.external')}`,
    );
    await expect(ppSetup).toHaveAttribute(
      'href',
      'https://github.com/geeera/private-product/blob/HEAD/.product-team/owner-checklist.md',
    );
    await expect(ppSetup).toHaveAttribute('target', '_blank');

    // REVIEW on #1591: each half must fill the row's own height (`--control-h`/`MIN_TAP_PX`), not just its text's
    // line height, or its tap target, hover background and focus ring all shrink below the row it sits in. The
    // row's own border-block-start takes one hairline off that for the content box the halves stretch into.
    const borderPx = await tokenPx(page, '--border-w');
    const minHalfPx = controlPxFor(test.info().project.name !== 'desktop') - borderPx;
    expect(
      meetsMinTap((await ppSetup.boundingBox())?.height, minHalfPx),
      'the setup half fills the row',
    ).toBe(true);
    const goalLink = page.getByTestId('overview-goal').first();
    if ((await goalLink.count()) > 0) {
      expect(
        meetsMinTap((await goalLink.boundingBox())?.height, minHalfPx),
        'the goal half fills the row',
      ).toBe(true);
    }

    await expectAccessible(page, 'All projects');

    await tc.click();
    await expect(page).toHaveURL(/\/p\/team-console\/board$/);
    await expect(page.getByTestId('stats').or(page.getByTestId('no-sprint'))).toBeVisible();
  });

  // #1649: a card's two-part footer (setup, goal) never cuts either half; short of room they stack, as on the phone.
  // The actions under it keep 8 px from it.
  for (const lang of ['ru', 'de'] as const) {
    test(`the setup and goal halves of a card's footer are whole, with room above «Действия» (${lang})`, async ({
      page,
    }) => {
      if (lang !== 'ru') {
        await page.goto('/settings');
        await switchLanguage(page, lang);
      }
      await page.goto('/overview');
      await expect(page.getByTestId('overview-row')).toHaveCount(2);
      const split = page.locator('.ov-goal--split');
      await expect(split.first()).toBeVisible();
      const cut = await split
        .locator('.ov-goal__text')
        .evaluateAll((texts) =>
          texts
            .filter((text) => text.scrollWidth > text.clientWidth + 1)
            .map((text) => `«${text.textContent?.trim()}» ${text.clientWidth} of ${text.scrollWidth} px`),
        );
      expect(cut, 'footer halves cut').toEqual([]);
      // «Действия» on a row of its own keeps a step of room under the row above it (it touched the goal row).
      const cramped = await page.getByTestId('commands-for').evaluateAll((buttons) =>
        buttons.flatMap((button) => {
          const above = button.closest('[tc-tile-actions]')?.previousElementSibling;
          if (above === null || above === undefined || above.matches('.ov')) {
            return [];
          }
          const gap = button.getBoundingClientRect().top - above.getBoundingClientRect().bottom;
          return gap < 8 - 0.5 ? [`${Math.round(gap)} px under .${above.classList[0] ?? ''}`] : [];
        }),
      );
      expect(cramped, '«Действия» too close to the row above').toEqual([]);
    });
  }

  test('#1423 O2: projects only, one card grid; «Доступны на GitHub: N» opens the Add project sheet', async ({
    page,
  }) => {
    await openOverview(page);
    // No repository list and no second «already in the console» list on the page itself.
    await expect(page.getByTestId('github-repositories')).toHaveCount(0);
    await expect(page.getByTestId('repos-registered')).toHaveCount(0);
    await expect(page.getByTestId('overview-list')).toHaveCount(1);
    if ((page.viewportSize()?.width ?? 0) >= 900) {
      // Peers side by side in the grid, not one card per row.
      const [tc, pp] = [
        await tileOf(page, 'team-console').boundingBox(),
        await tileOf(page, 'private-product').boundingBox(),
      ];
      expect(Math.abs((tc?.y ?? 0) - (pp?.y ?? 0))).toBeLessThanOrEqual(1 + EPSILON_PX);
    }

    // The mock installation lists design-board and no-yml besides the two projects.
    const line = page.getByTestId('overview-github-line');
    await expect(line).toHaveText(new RegExp(ru('overview.github.line', { n: 2 })));
    await line.click();
    const sheet = page.getByRole('dialog', { name: ru('shell.addProject') });
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('[data-group="addable"] [data-repo]')).toHaveCount(2);
    await expect(sheet.locator('[data-repo="geeera/team-console"]')).toHaveCount(0);
    await expectAccessible(page, 'All projects, the Add project sheet');

    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(line).toBeFocused();
  });

  test('#1423 O2: the #add-project deep link (ADD_PROJECT_URL) opens the sheet and drops the fragment', async ({
    page,
  }) => {
    await page.goto('/overview#add-project');
    const sheet = page.getByRole('dialog', { name: ru('shell.addProject') });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId('github-repositories')).toBeVisible();
    await expect(page).toHaveURL(/\/overview$/);
    await expect(page.getByTestId('overview-row')).toHaveCount(2);
    await expectAccessible(page, 'All projects opened at Add project');
  });

  /** The stack's own overview, with the first project's sprint moved to the day asked for. */
  async function moveDemo(page: Page, dueOn: string): Promise<void> {
    // The read carries the device's `?tz=` (#1299): matched by path, not by the whole address.
    await page.route(
      (url) => url.pathname === OVERVIEW,
      async (route) => {
        await rewriteJson<OverviewDto>(route, (body) => ({
          ...body,
          projects: body.projects.map((project) =>
            project.kind === 'read' && project.slug === 'team-console' && project.sprint !== null
              ? { ...project, sprint: { ...project.sprint, dueOn } }
              : project,
          ),
        }));
      },
    );
  }

  test('#359: the card counts the days to the demo and its meter fills from empty', async ({
    page,
  }, testInfo) => {
    await moveDemo(page, contextDay(testInfo, 3));
    await openOverview(page);

    const countdown = tileOf(page, 'team-console').getByTestId('countdown');
    await expect(countdown).toHaveText(ru('overview.countdown.few', { n: 3 }));
    await expect(countdown).not.toHaveClass(/ov__countdown--today/);
    await expect(countdown).toHaveCSS('font-family', /^"?IBM Plex Sans/);
    const fill = tileOf(page, 'team-console').locator('.tc-meter__fill');
    await expect(fill).toHaveClass(/tc-meter__fill--appear/);
    await expect(fill, 'the fill grows over a real duration').not.toHaveCSS('animation-duration', '0s');
    await expectAccessible(page, 'All projects with the demo countdown');
  });

  test('#359: on the demo day the card says so in the accent', async ({ page }, testInfo) => {
    await moveDemo(page, contextDay(testInfo, 0));
    await openOverview(page);

    const countdown = tileOf(page, 'team-console').getByTestId('countdown');
    await expect(countdown).toHaveText(ru('overview.countdownToday'));
    await expect(countdown).toHaveClass(/ov__countdown--today/);
    await expectAccessible(page, 'All projects on the demo day');
  });

  test('#359: under reduced motion the meters are filled at once, the text is unchanged', async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await moveDemo(page, contextDay(testInfo, 3));
    await openOverview(page);

    await expect(tileOf(page, 'team-console').getByTestId('countdown')).toHaveText(
      ru('overview.countdown.few', { n: 3 }),
    );
    await expect(tileOf(page, 'team-console').locator('.tc-meter__fill')).toHaveCSS('animation-name', 'none');
  });

  test('#943: under RTL the meter fill grows from the right, its transform-origin following', async ({
    page,
  }) => {
    // Reduced motion settles the fill at its full, untransformed width, so the comparison below is not a
    // mid-animation race against the scaleX transform.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openOverview(page);
    // Set after load (not an init script): the browser recalculates `:dir()` matches on the attribute
    // mutation itself, so the computed style below already reflects it.
    await page.evaluate(() => document.documentElement.setAttribute('dir', 'rtl'));

    const fill = tileOf(page, 'team-console').locator('.tc-meter__fill');
    const width = await fill.evaluate((el) => el.getBoundingClientRect().width);
    const originX = await fill.evaluate((el) => parseFloat(getComputedStyle(el).transformOrigin));
    expect(Math.round(originX)).toBe(Math.round(width));
  });

  test('the number on a tile is the number of cards on Needs you (#1424)', async ({ page, request }) => {
    const needsYou = (await (await request.get('/api/v1/needs-you')).json()) as NeedsYouDto;
    const waiting = needsYou.items.filter((item) => item.project.slug === 'team-console').length;
    expect(waiting, 'the fixture repository has items waiting').toBeGreaterThan(0);

    await openOverview(page);
    await expect(tileOf(page, 'team-console').getByTestId('needs-you')).toHaveText(
      new RegExp(`^${waiting} жд(ёт|ут) вас$`),
    );
    // private-product has none, so every card on Needs you belongs to team-console.
    await expect(tileOf(page, 'private-product').getByTestId('needs-you')).toHaveCount(0);

    await page.goto('/needs-you');
    await expect(page.locator('li[data-number]')).toHaveCount(waiting);
  });

  test('the keyboard reaches a tile and Enter opens its board', async ({ page }) => {
    await openOverview(page);
    const target = tileOf(page, 'team-console');
    let reached = false;
    for (let step = 0; step < 30 && !reached; step += 1) {
      await page.keyboard.press('Tab');
      reached = await target.evaluate((el) => el === document.activeElement);
    }
    expect(reached, 'Tab reaches the team-console tile').toBe(true);
    await expect(target).toBeFocused();
    // The focus ring is drawn (the kit's focus token), not left to the browser default or hidden.
    await expect(target).not.toHaveCSS('outline-style', 'none');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/p\/team-console\/board$/);
  });

  test('a project that cannot be read shows why in its own tile; the other still loads', async ({ page }) => {
    // The Worker's per-project failure (#27 spec in apps/api) as the client receives it.
    await page.route(
      (url) => url.pathname === OVERVIEW,
      async (route) => {
        await rewriteJson<OverviewDto>(route, (body) => ({
          ...body,
          projects: body.projects.map((project) =>
            project.slug === 'private-product'
              ? {
                  kind: 'failed' as const,
                  slug: project.slug,
                  name: project.name,
                  problem: {
                    type: 'github-app-not-installed',
                    title: 'The console app is not installed on this repository',
                    status: 409,
                  },
                }
              : project,
          ),
        }));
      },
    );
    await openOverview(page);

    await expect(tileOf(page, 'private-product').getByTestId('problem')).toHaveText(
      ru('overview.problem.lead', { reason: ru('overview.problem.github-app-not-installed') }),
    );
    await expect(tileOf(page, 'private-product')).toHaveAttribute('href', '/p/private-product/board');
    await expect(tileOf(page, 'team-console').getByTestId('team')).toHaveText(ru('overview.team.running'));
    await expectAccessible(page, 'All projects, a project failing');
  });
});

test.describe('with the team paused by the owner', () => {
  test.beforeAll(async ({ stack }) => {
    requireLocalStack(stack);
    await seed(stack, ['geeera/team-console', 'geeera/private-product']);
    // The fake GitHub serves the run log thread (#22), so the owner's pause lands on it as on GitHub.
    await seedFakeRunLog(stack);
    const api = await apiClient(stack);
    try {
      const paused = await api.post('/api/v1/projects/team-console/team/pause', { data: { reason: 'e2e' } });
      expect(paused.status(), await paused.text()).toBe(201);
    } finally {
      await api.dispose();
    }
  });

  // The fake GitHub outlives `seed`: resume, so later specs of this worker find the team running again.
  test.afterAll(async ({ stack }) => {
    const api = await apiClient(stack);
    try {
      const resumed = await api.post('/api/v1/projects/team-console/team/resume', { data: {} });
      expect(resumed.status(), await resumed.text()).toBe(201);
    } finally {
      await api.dispose();
    }
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`shows the project paused (${colorScheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      await openOverview(page);
      await expect(tileOf(page, 'team-console').getByTestId('team')).toHaveText(ru('overview.team.paused'));
      await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);
      await expectAccessible(page, `All projects, paused (${colorScheme})`);
    });
  }
});
