import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { LANGUAGES, OWNER_ACCOUNT_ID, type SprintDto } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { copyIn, ru } from './support/i18n';
import { settled } from './support/motion';
import { holdRead } from './support/route-body';
import { controlPxFor } from './support/tap-target';
import {
  clearFakeMilestones,
  fakePost,
  RUN_LOG_ISSUE,
  seed,
  seedFakeRunLog,
  type Stack,
} from './support/stack';
import { switchToConsoleTracker } from './support/tracker-seed';
import { switchLanguage } from './support/language';

/**
 * The compact board (#275) at 390×844 (iphone) and 1440×900 (desktop), on the mock repository (20 sprint issues,
 * 10 of them done, its open pull requests with #40 failing, 3 runs seeded per test): the key status is on the first
 * screen, no label wraps, the phone's lists are tabs and its lane switcher one row, every list stops at five rows,
 * and the tiles jump to their list.
 */

const BOARD = '/p/team-console/board';
const SPRINT = '/api/v1/projects/team-console/sprint';
const isPhone = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 900;
const BOARD_SCOPE = { root: 'main', skip: '' };
const REPO = 'geeera/team-console';
const MINUTE = 60_000;
/** «Прогоны 3»: the runs every test seeds. */
const RUNS_TAB = ru('board.tabs.runs', { n: 3 });

/**
 * The PR tab's label for the fixture's current open pull request count: other PRs (#176's design review among
 * them, #293) share this mock repository, so the count must come from the sprint read model rather than a number
 * fixed in the spec.
 */
async function pullsTabLabel(request: APIRequestContext): Promise<string> {
  const sprint = (await (await request.get(SPRINT)).json()) as SprintDto;
  return ru('board.tabs.pulls', { n: sprint.openPullRequests.length });
}
/** The text stress scroll-regions uses: wider type, as on CI's Linux fonts, must not cut a tile value. */
const WIDE_TYPE = 'html { letter-spacing: 0.08em; }';

/**
 * The run log is fake-GitHub state other specs rewrite (board-run-state leaves it empty): reset it to three runs —
 * dev running, qa and pm finished — so nothing here depends on which spec ran before.
 */
async function seedRuns(stack: Stack): Promise<void> {
  await seedFakeRunLog(stack);
  const now = Date.now();
  const entries = [
    { run: 'c-r1', slot: 'slot-pm', state: 'started', minutesAgo: 60 },
    { run: 'c-r1', slot: 'slot-pm', state: 'finished', minutesAgo: 50 },
    { run: 'c-r2', slot: 'slot-qa', state: 'started', minutesAgo: 40 },
    { run: 'c-r2', slot: 'slot-qa', state: 'finished', minutesAgo: 30 },
    { run: 'c-r3', slot: 'slot-dev', state: 'started', minutesAgo: 5 },
  ];
  for (const entry of entries) {
    await fakePost(stack, '/_fake/comment', {
      repo: REPO,
      number: RUN_LOG_ISSUE,
      body: `<!-- pt-run id=${entry.run} slot=${entry.slot} state=${entry.state} -->\n**${entry.slot}** ${entry.state}`,
      author: 'geeera',
      createdAt: now - entry.minutesAgo * MINUTE,
    });
  }
}

test.beforeEach(async ({ stack }) => {
  requireLocalStack(stack);
  // The mock's own milestones (#382): Sprint 01 current, its demo a week from today whatever the date.
  await clearFakeMilestones(stack, REPO);
  await seed(stack, [REPO]);
  await seedRuns(stack);
});

async function openBoard(page: Page, path = BOARD): Promise<void> {
  await page.goto(path);
  await expect(page.getByTestId('stats')).toBeVisible();
  // The «waiting for you» count arrives from the shell's own poll.
  await expect(page.getByTestId('waiting-stat')).toHaveAttribute('data-waiting', /^\d+$/);
  await page.waitForLoadState('networkidle');
}

/** The bottom of the first screen: above the phone's tab bar, the viewport on a wide screen. */
async function foldOf(page: Page): Promise<number> {
  const viewport = page.viewportSize()?.height ?? 0;
  const tabBar = page.locator('nav[tc-tab-bar][bottom]');
  if ((await tabBar.count()) === 0) {
    return viewport;
  }
  return (await tabBar.boundingBox())?.y ?? viewport;
}

async function expectAboveFold(page: Page, target: Locator, what: string): Promise<void> {
  const fold = await foldOf(page);
  const box = await target.boundingBox();
  expect(box, what).not.toBeNull();
  expect(box?.y ?? -1, `${what}: top`).toBeGreaterThanOrEqual(0);
  expect((box?.y ?? 0) + (box?.height ?? 0), `${what}: bottom`).toBeLessThanOrEqual(fold + 0.5);
}

/**
 * Runs in the page: every visible label inside `root` (and outside `skip`, a selector list starting with a comma) that renders on more than one line (its text's line boxes have
 * more than one top), or is cut by its box. Buttons, chips, tabs, tile labels and values, lane cells, headings of lists.
 */
function wrappedLabelsOf({ root, skip }: { root: string; skip: string }): string[] {
  const selectors = [
    'button',
    'a[tc-button]',
    'tc-chip',
    '[role="tab"]',
    '.tc-stat__label',
    // #1649: a tile's value may wrap at words in a narrow tile (Plex is wider); it is never cut (cutTileValuesOf).
    '.tc-stat__sub',
    '.tc-lanes__cell-name',
    '.shell__switch-name',
    '.tc-lane__head',
    '.board__section-title',
    '.repos__title',
    '.repo__name',
    '.repo__meta',
  ];
  const found: string[] = [];
  const scope = document.querySelector(root);
  for (const element of Array.from(scope?.querySelectorAll<HTMLElement>(selectors.join(',')) ?? [])) {
    if (
      element.closest(`.tc-sr-only, [hidden], [aria-hidden="true"]${skip}`) !== null ||
      element.offsetParent === null
    ) {
      continue;
    }
    // A lane cell stacks its name over its count on purpose; its name is checked on its own. A tile's button is the
    // whole tile (label over value), so its label and sub line are checked on their own too (#1649).
    if (element.matches('.tc-lanes__cell, .tc-stat__action')) {
      continue;
    }
    const range = document.createRange();
    range.selectNodeContents(element);
    const tops = new Set(
      Array.from(range.getClientRects())
        .filter((rect) => rect.width > 0 && rect.height > 0)
        .map((rect) => Math.round(rect.top + rect.height / 2)),
    );
    // Line boxes of one line share a middle within a few pixels (an icon beside the text sits a little higher).
    const middles = [...tops].sort((a, b) => a - b);
    const lines = middles.filter(
      (middle, index) => index === 0 || middle - (middles[index - 1] ?? 0) > 6,
    ).length;
    const text = element.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    if (lines > 1) {
      found.push(
        `${element.tagName.toLowerCase()}.${element.classList[0] ?? ''} «${text}» on ${lines} lines`,
      );
    }
    // A narrow cell (a lane name) clips with an ellipsis instead of wrapping, so the line count alone misses it.
    const style = getComputedStyle(element);
    const clips = style.textOverflow === 'ellipsis' || style.overflowX === 'hidden';
    if (clips && element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 1) {
      found.push(`${element.tagName.toLowerCase()}.${element.classList[0] ?? ''} «${text}» is cut`);
    }
  }
  return found;
}

/** Runs in the page: tile values cut by an ellipsis (the spec allows it as a last resort; the fixture must fit). */
function cutTileValuesOf(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-testid="stats"] .tc-stat__text'))
    .filter((element) => element.scrollWidth > element.clientWidth + 1)
    .map((element) => element.textContent?.trim() ?? '');
}

/** No tile value ends in an ellipsis, also with wider type (the fit must not rest on one machine's font). */
async function expectNoCutTileValue(page: Page): Promise<void> {
  expect(await page.evaluate(cutTileValuesOf), 'no tile value cut').toEqual([]);
  await page.addStyleTag({ content: WIDE_TYPE });
  expect(await page.evaluate(cutTileValuesOf), 'no tile value cut with wider type').toEqual([]);
  await page.evaluate(() => document.head.lastElementChild?.remove());
}

test('the key status is on the first screen: sprint, demo date and the four tiles', async ({ page }) => {
  await openBoard(page);

  await expectAboveFold(page, page.getByTestId('demo'), 'the demo leaf');
  // #363: the tear-off leaf says how many days are left; #1145 S8: it is the kit's demo chip, as tall as any chip.
  await expect(page.getByTestId('demo')).toHaveText(/^Демо .+ · через \d+ /);
  await expect(page.getByTestId('demo').locator('tc-chip.tc-chip--demo')).toHaveCSS('height', '22px');
  for (const tile of ['done-stat', 'ci-stat', 'team-stat', 'waiting-stat']) {
    await expectAboveFold(page, page.getByTestId(tile), tile);
  }
  // The title and the demo date share one line.
  const title = await page.getByRole('heading', { level: 2, name: 'Sprint 01' }).boundingBox();
  const demo = await page.getByTestId('demo').boundingBox();
  expect(
    Math.abs((title?.y ?? 0) + (title?.height ?? 0) / 2 - ((demo?.y ?? 0) + (demo?.height ?? 0) / 2)),
  ).toBeLessThan(8);

  if (isPhone(page)) {
    // 2×2: Done and CI side by side, Runs and «waiting» under them; the tabs right after.
    await settled(page);
    const boxes = await Promise.all(
      ['done-stat', 'ci-stat', 'team-stat', 'waiting-stat'].map((id) => page.getByTestId(id).boundingBox()),
    );
    expect(boxes[0]?.y).toBe(boxes[1]?.y);
    expect(boxes[2]?.y).toBe(boxes[3]?.y);
    expect(boxes[2]?.y ?? 0).toBeGreaterThan(boxes[0]?.y ?? 0);
    await expect(page.getByTestId('open-stat')).toHaveCount(0);
    await expect(page.getByTestId('done-stat')).toContainText(ru('board.stat.doneSub', { n: 10 }));
    await expectAboveFold(page, page.getByRole('tablist', { name: ru('board.tabs.label') }), 'the tabs');
  } else {
    // Five tiles in one row, then PRs and runs beside the issues, both headings on the first screen.
    const tops = await page
      .getByTestId('stats')
      .locator('div[tc-stat]')
      .evaluateAll((tiles) => tiles.map((tile) => Math.round(tile.getBoundingClientRect().top)));
    expect(tops).toHaveLength(5);
    expect(new Set(tops).size).toBe(1);
    await expectAboveFold(
      page,
      page.getByTestId('pulls').getByRole('heading', { level: 2 }),
      'the PR heading',
    );
    await expectAboveFold(
      page,
      // #1423 C6: the lane opens with «Team jobs», the runs heading follows it.
      page.getByTestId('runs').getByRole('heading', { level: 2 }).first(),
      'the runs lane heading',
    );
    await expect(page.getByRole('tablist')).toHaveCount(0);
  }
  await expectNoCutTileValue(page);
  await expectAccessible(page, 'Compact board');
});

for (const lang of LANGUAGES) {
  test(`no button, chip, tab or tile label wraps (${lang})`, async ({ page }) => {
    if (lang !== 'ru') {
      await page.goto('/settings');
      // The choice is stored once the language has loaded; the full load below must not race it.
      await switchLanguage(page, lang);
    }
    await openBoard(page);
    expect(await page.evaluate(wrappedLabelsOf, BOARD_SCOPE), 'the board').toEqual([]);
    expect(await page.evaluate(cutTileValuesOf), 'no tile value cut').toEqual([]);
    if (isPhone(page)) {
      // #1649: all five lanes show whole at 390 and on the narrowest common phone (375); a lane past the edge only
      // scrolls into view, which reads as a cut, faded name.
      const switcher = page.locator('.tc-lanes__switch');
      for (const width of [390, 375]) {
        await page.setViewportSize({ width, height: 844 });
        const overflow = await switcher.evaluate((element) => element.scrollWidth - element.clientWidth);
        expect(overflow, `the five lanes fit at ${width} px`).toBeLessThanOrEqual(1);
      }
      await page.setViewportSize({ width: 390, height: 844 });
      for (const tab of ['board.tabs.pulls', 'board.tabs.runs']) {
        const copy = copyIn(lang);
        await page
          .getByRole('tab', { name: new RegExp(`^${copy(tab, { n: 0 }).replace(/\s*0$/, '')}`) })
          .click();
        expect(await page.evaluate(wrappedLabelsOf, BOARD_SCOPE), tab).toEqual([]);
      }
    }
    // The Add project sheet: «Доступны на GitHub» beside or above «Обновить», and the repository rows (#275 §7.9).
    await page.goto('/overview#add-project');
    await expect(
      page.getByTestId('github-repositories').locator('[data-repo="geeera/private-product"]'),
    ).toBeVisible();
    const repos = page.getByTestId('github-repositories');
    // The #278 callout's long button wraps on purpose (#281); everything else in the block keeps one line.
    const wrapped = await page.evaluate(wrappedLabelsOf, {
      root: '[data-testid="github-repositories"]',
      skip: ', .repos__missing, .byname',
    });
    expect(wrapped, 'the repository block').toEqual([]);
    // The Add button is the standard control height, centred on its row.
    const row = repos.locator('[data-repo="geeera/private-product"]');
    const add = row.getByTestId('repo-add');
    await settled(page);
    const [rowBox, addBox] = [await row.boundingBox(), await add.boundingBox()];
    expect(addBox?.height ?? 0).toBeLessThanOrEqual(controlPxFor(isPhone(page)) + 0.5);
    const rowMiddle = (rowBox?.y ?? 0) + (rowBox?.height ?? 0) / 2;
    expect(Math.abs((addBox?.y ?? 0) + (addBox?.height ?? 0) / 2 - rowMiddle)).toBeLessThan(2);
  });
}

// The top bar's title shares one row with the project switcher, the environment mark and, on the console tracker,
// the «+» button: the narrowest case a title meets (it was cut in pt-BR and es). Phone only, like the bar itself.
for (const lang of LANGUAGES) {
  test(`the top bar title fits beside the «+» and the environment mark (${lang})`, async ({
    page,
  }, testInfo) => {
    test.skip(!isPhone(page), 'the top bar is the phone layout');
    await switchToConsoleTracker(testInfo.workerIndex, 'team-console', 'TC');
    if (lang !== 'ru') {
      await page.goto('/settings');
      await switchLanguage(page, lang);
    }
    // #1693: the runner warning comes late and takes room too; then the mark gives way, not the title.
    const releaseRunners = await holdRead(page, `accounts/${OWNER_ACCOUNT_ID}/runners`);
    await page.goto('/needs-you');
    await expect(page.getByTestId('new-task-open')).toBeVisible();
    await expect(page.getByTestId('environment-mark')).toBeVisible();
    const bar = { root: 'header.shell__bar', skip: '' };
    expect(await page.evaluate(wrappedLabelsOf, bar), 'the top bar').toEqual([]);
    // #1219: headroom, not an exact fit — wider type (CI's Linux fonts, a future copy change) must not cut it.
    await page.addStyleTag({ content: WIDE_TYPE });
    expect(await page.evaluate(wrappedLabelsOf, bar), 'the top bar with wider type').toEqual([]);
    releaseRunners();
    await expect(page.getByTestId('bar-runner-help')).toBeVisible();
    expect(await page.evaluate(wrappedLabelsOf, bar), 'the top bar with the runner warning').toEqual([]);

    // #1733: at 320 px too the late warning cuts no title that was whole before it.
    await page.setViewportSize({ width: 320, height: 780 });
    const release = await holdRead(page, `accounts/${OWNER_ACCOUNT_ID}/runners`);
    await page.goto('/needs-you');
    await expect(page.getByTestId('new-task-open')).toBeVisible();
    await settled(page);
    // «Ещё» may get its dot, which would read as a second line.
    const words = { ...bar, skip: ', .tc-action-bar__more' };
    const cutBefore = await page.evaluate(wrappedLabelsOf, words);
    release();
    await expect(page.getByTestId('bar-runner-help')).toBeAttached();
    await settled(page);
    expect(await page.evaluate(wrappedLabelsOf, words), 'the top bar at 320 px').toEqual(cutBefore);
  });
}

test('the phone: lists are tabs, the lane switcher is one row and opens on the blockers', async ({
  page,
  request,
}) => {
  test.skip(!isPhone(page), 'the tabs and the lane switcher are the narrow layout');
  await openBoard(page);

  const tabs = page.getByRole('tablist', { name: ru('board.tabs.label') }).getByRole('tab');
  await expect(tabs).toHaveText([ru('board.tabs.tasks', { n: 20 }), await pullsTabLabel(request), RUNS_TAB]);
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');

  const switcher = page.getByRole('group', { name: ru('board.lanes') });
  const cells = switcher.getByRole('button');
  await expect(cells).toHaveCount(5);
  const tops = await cells.evaluateAll((buttons) =>
    buttons.map((button) => button.getBoundingClientRect().top),
  );
  expect(new Set(tops).size, 'one row at 390 px').toBe(1);
  for (const height of await cells.evaluateAll((buttons) =>
    buttons.map((button) => button.getBoundingClientRect().height),
  )) {
    expect(height).toBeGreaterThanOrEqual(44);
  }
  await expect(
    switcher.getByRole('button', { name: new RegExp(`^${ru('board.status.blocked')}\\s*,\\s*3$`) }),
  ).toHaveAttribute('aria-pressed', 'true');
  // An empty lane is dimmed but still a button.
  await expect(
    switcher.getByRole('button', { name: new RegExp(`^${ru('board.status.qa')}\\s*,\\s*0$`) }),
  ).toBeEnabled();

  // Arrow keys move between the board's tabs and select them (APG, automatic activation).
  await tabs.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(1)).toBeFocused();
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('pulls')).toBeVisible();
  await expect(page.getByTestId('pulls').locator('tc-list-row').first()).toHaveAttribute('data-number', '40');
});

test('a list shows five rows, then «Показать ещё N»', async ({ page }) => {
  await openBoard(page);
  const done = page.locator('tc-lane[data-status="done"]');
  if (isPhone(page)) {
    await page
      .getByRole('group', { name: ru('board.lanes') })
      .getByRole('button', { name: new RegExp(`^${ru('board.status.done')}\\s*,\\s*10$`) })
      .click();
  } else {
    // Done is folded to its heading on a wide screen.
    await expect(done.locator('tc-list-row')).toHaveCount(0);
    await done.getByTestId('done-toggle').click();
    await expect(done.getByTestId('done-toggle')).toHaveAttribute('aria-expanded', 'true');
  }
  await expect(done.locator('tc-list-row')).toHaveCount(5);
  const more = done.getByTestId('show-more');
  await expect(more).toHaveText(ru('board.more', { n: 5 }));
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await more.click();
  await expect(done.locator('tc-list-row')).toHaveCount(10);
  await expect(more).toHaveText(ru('board.less'));
  await expect(more).toBeFocused();
  await expectAccessible(page, 'Done lane expanded');
});

test('the CI tile shows the PR list, failing first, and moves focus to it', async ({ page, request }) => {
  await openBoard(page);
  const ci = page.getByTestId('ci-stat').getByRole('button', {
    name: ru('board.tile.openAria', {
      label: ru('board.stat.ci'),
      value: ru('board.ci.summary.failure.one', { n: 1 }),
      target: ru('board.tile.target.pulls'),
    }),
  });
  await ci.click();
  const pulls = page.getByTestId('pulls');
  await expect(pulls).toBeVisible();
  if (isPhone(page)) {
    await expect(pulls).toBeFocused();
    await expect(page.getByRole('tab', { name: await pullsTabLabel(request) })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  } else {
    await expect(pulls.getByRole('heading', { level: 2 })).toBeFocused();
    // The list is already on screen at 1440: the ring is the visible outcome (#329).
    await expect(pulls).toHaveClass(/tc-arrival/);
  }
  await expect(pulls.locator('tc-list-row').first()).toHaveAttribute('data-number', '40');
  await expect(pulls).toBeInViewport();
});

test('the runs tile shows the runs and moves focus to them; «Ждут вас» opens the questions', async ({
  page,
}) => {
  await openBoard(page);
  await page.getByTestId('team-stat').getByRole('button').click();
  const runs = page.getByTestId('runs');
  await expect(runs.getByTestId('run')).toHaveCount(3);
  await expect(runs.getByTestId('run').first()).toBeInViewport();
  if (isPhone(page)) {
    await expect(runs).toBeFocused();
    await expect(page.getByRole('tab', { name: RUNS_TAB })).toHaveAttribute('aria-selected', 'true');
  } else {
    await expect(
      runs.getByRole('heading', { level: 2, name: new RegExp(ru('board.runs.title')) }),
    ).toBeFocused();
    await expect(runs).toHaveClass(/tc-arrival/);
  }
  await expectAccessible(page, 'board after a tile jump');

  await page.getByTestId('waiting-stat').getByRole('button').click();
  await expect(page).toHaveURL(/\/p\/team-console\/questions$/);
});

test('a tile with no destination shows no › and is not a button', async ({ page }) => {
  await openBoard(page);
  const done = page.getByTestId('done-stat');
  await expect(done.getByRole('button')).toHaveCount(0);
  await expect(done.locator('.tc-stat__chevron')).toHaveCount(0);
  for (const tile of ['ci-stat', 'team-stat', 'waiting-stat']) {
    await expect(page.getByTestId(tile).getByRole('button')).toHaveCount(1);
    await expect(page.getByTestId(tile).locator('.tc-stat__chevron')).toHaveCount(1);
  }
});

test('a deep link opens the runs tab, and the phone opens on the last tab next time', async ({
  page,
  request,
}) => {
  test.skip(!isPhone(page), 'tabs are the narrow layout');
  const pullsTab = await pullsTabLabel(request);
  await openBoard(page, `${BOARD}?tab=runs`);
  await expect(page.getByRole('tab', { name: RUNS_TAB })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: pullsTab }).click();

  await openBoard(page);
  await expect(page.getByRole('tab', { name: pullsTab })).toHaveAttribute('aria-selected', 'true');
});

/**
 * #294: the board between the phone and a full Mac — a 1024 px screen, and a Mac with the Commands pane open. The
 * layout follows the board's own width: issues and PRs stay two columns with «Открытые PR» on the first screen, the
 * tiles fill whole rows (never one alone), and no tile value is cut.
 */
const MID_WIDTHS = [
  { name: '1024×768', viewport: { width: 1024, height: 768 }, pane: false },
  { name: '1280×800 with the Commands pane', viewport: { width: 1280, height: 800 }, pane: true },
  { name: '1440×900 with the Commands pane', viewport: { width: 1440, height: 900 }, pane: true },
] as const;

for (const { name, viewport, pane } of MID_WIDTHS) {
  test(`${name}: two columns, PRs on the first screen, no tile alone on its row`, async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'a Mac-width layout');
    await page.setViewportSize(viewport);
    await openBoard(page);
    if (pane) {
      await page.getByTestId('commands-open').click();
      await expect(page.locator('tc-commands-pane')).toBeVisible();
      await page.waitForLoadState('networkidle');
    }

    await settled(page);
    const tasks = await page.locator('.board__tasks').boundingBox();
    const pulls = page.getByTestId('pulls');
    const pullsBox = await pulls.boundingBox();
    expect(pullsBox?.x ?? 0, 'PRs beside the issues').toBeGreaterThan(
      (tasks?.x ?? 0) + (tasks?.width ?? 0) - 1,
    );
    await expectAboveFold(page, pulls.getByRole('heading', { level: 2 }), 'the PR heading');

    const tops = await page
      .getByTestId('stats')
      .locator('div[tc-stat]')
      .evaluateAll((tiles) => tiles.map((tile) => Math.round(tile.getBoundingClientRect().top)));
    const perRow = [...new Set(tops)].map((top) => tops.filter((each) => each === top).length);
    expect(
      perRow.every((count) => count === perRow[0]),
      `tiles per row ${perRow.join(' + ')}`,
    ).toBe(true);
    for (const tile of ['done-stat', 'ci-stat', 'team-stat', 'waiting-stat']) {
      await expectAboveFold(page, page.getByTestId(tile), tile);
    }
    await expectNoCutTileValue(page);
    expect(await page.evaluate(wrappedLabelsOf, BOARD_SCOPE), 'no wrapped label').toEqual([]);
    await expectAccessible(page, `Board at ${name}`);
  });
}
