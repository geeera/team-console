import type { Page } from '@playwright/test';
import { addDays, calendarDayOf } from '@shared/contracts';
import { animationsSettled } from './support/axe';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { clippedBlocksOf, scrollRegionsOf, strayScrollsOf } from './support/scroll-regions';
import { apiClient, clearFakeMilestones, fakePost, seed } from './support/stack';
import { openDesignFromCanvas } from './support/design-canvas';
import { createItem, createSprint, switchToConsoleTracker } from './support/tracker-seed';
import { fetchRoute } from './support/route-body';

/**
 * One scroll at a time (#274, root cause in the #275 spec), at 375×812 (iphone) and 1280×800 (desktop), the scroll
 * audit's sizes (#507) and smaller than the projects' own 390×844 and 1440×900: every screen scrolls the document and nothing else — not `<main>`, never a scroll inside a scroll — so the iPhone's status-bar
 * tap reaches the top; with a dialog open only that dialog's body scrolls, while the page and any sheet underneath
 * hold still. The «Попросить PM» form fits the screen with its title and actions in view.
 *
 * A scroll region is an element with `overflow: auto|scroll` whose content is larger than its box, or the document
 * when it overflows. Besides the document only a column pinned to the viewport may scroll (sticky or fixed and wholly
 * on the screen: the Commands pane and the task pane beside a wide page), because it never moves with the page. And no
 * block is cut off (#507): nothing clipped by a box that does not scroll, nothing pinned past the screen's edge.
 */

const REPO = 'geeera/team-console';
const ISSUE = 36;
const TODAY = calendarDayOf(Date.now());

const STORYBOOK = 'https://team-console-storybook.pages.dev';
/** The fixture repository's design issue with renders (design-viewer.e2e). */
const DESIGN_ISSUE = 90004;

/**
 * `isTall`: long enough with the seeded data that the document itself must scroll. `waitFor`: a test id the screen
 * shows once its widest content is in (All projects' missing-repository step, #278, with its long GitHub link).
 */
const SCREENS: readonly { path: string; isTall: boolean; waitFor?: string }[] = [
  { path: '/needs-you', isTall: true },
  // The repositories moved into the Add project sheet (#1423 O2); the line's count means the list has loaded.
  { path: '/overview', isTall: false, waitFor: 'overview-github-count' },
  { path: '/p/team-console/questions', isTall: true },
  { path: '/p/team-console/demo', isTall: true },
  // #275: the compact board fits the first screen with this sprint; it still never scrolls inside itself.
  { path: '/p/team-console/board', isTall: false },
  // The design canvas (#780 S5) pans inside its own viewport, which clips rather than scrolls.
  { path: '/p/team-console/artifacts', isTall: false },
  { path: '/settings', isTall: false },
  { path: '/settings/runners', isTall: false },
  { path: '/settings/projects/team-console', isTall: false },
  { path: '/admin/environment', isTall: false },
  // Project not found: an unknown slug, and an address outside every route.
  { path: '/p/no-such-project/questions', isTall: false },
  { path: '/no-such-page', isTall: false },
];

/** The audit's widths (#507): the iPhone mini / SE class and a 13" laptop. */
const AUDIT_VIEWPORTS = {
  iphone: { width: 375, height: 812 },
  desktop: { width: 1280, height: 800 },
} as const;

/**
 * Sideways overflow (#281 QA): the document must never be wider than the screen, and no element may stick out past
 * its right edge — `overflow-x: clip` on the shell would hide it, not make it readable. Content inside its own
 * horizontal scroller (a code block, the tab bar) and visually hidden text are not page width.
 */
async function sidewaysOverflowOf(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const root = document.scrollingElement ?? document.documentElement;
    const found: string[] = [];
    if (root.scrollWidth > root.clientWidth) {
      found.push(`document ${root.scrollWidth}px in ${root.clientWidth}px`);
    }
    const main = document.querySelector('main');
    const edge = root.clientWidth;
    const ownScroller = (element: Element): boolean => {
      for (let node = element.parentElement; node !== null && node !== main; node = node.parentElement) {
        if (getComputedStyle(node).overflowX !== 'visible') {
          return true;
        }
      }
      return false;
    };
    for (const element of Array.from(main?.querySelectorAll('*') ?? [])) {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.right <= edge + 1 || element.closest('.tc-sr-only') !== null) {
        continue;
      }
      if (!ownScroller(element)) {
        found.push(
          `${element.tagName.toLowerCase()}.${element.classList[0] ?? ''} right ${Math.round(box.right)}px`,
        );
      }
    }
    return found.slice(0, 5);
  });
}

const documentScrolls = (page: Page): Promise<boolean> =>
  page.evaluate(() => document.documentElement.scrollHeight > document.documentElement.clientHeight);

/** Answers the Storybook embed of the demo section locally instead of the internet. */
async function servePreviews(page: Page, allow: (origin: string) => void): Promise<void> {
  allow(STORYBOOK);
  await page.route(`${STORYBOOK}/**`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><html lang="en"><head><title>Storybook</title></head><body><main><h1>Storybook preview</h1></main></body></html>',
    }),
  );
}

/** Every element of `selector` lies wholly inside the viewport. */
async function expectWithinViewport(page: Page, selector: string, what: string): Promise<void> {
  const viewport = page.viewportSize();
  const box = await page.locator(selector).last().boundingBox();
  expect(box, what).not.toBeNull();
  if (box === null || viewport === null) {
    return;
  }
  expect(box.y, `${what}: top`).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height, `${what}: bottom`).toBeLessThanOrEqual(viewport.height + 0.5);
}

const dialog = (page: Page) => page.getByRole('dialog').last();

/** A pinned column (#507): wholly on the screen, top to bottom, wherever the page is scrolled. */
async function expectPinnedOnScreen(page: Page, selector: string, what: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const box = await page.locator(selector).boundingBox();
        const height = page.viewportSize()?.height ?? 0;
        return box !== null && box.y >= -0.5 && box.y + box.height <= height + 0.5;
      },
      { message: `${what} ends at the screen edge` },
    )
    .toBe(true);
}

async function openRequestForm(page: Page): Promise<void> {
  await page.getByTestId('commands-open').click();
  await expect(page.getByTestId('issues-group')).toBeVisible();
  await page.getByTestId('ask-command').click();
  await expect(dialog(page).getByRole('heading', { name: ru('commands.pick.title') })).toBeVisible();
  await dialog(page).getByLabel(ru('commands.pick.find')).fill(String(ISSUE));
  await dialog(page).locator(`tc-list-row[data-number="${ISSUE}"] button`).click();
  await expect(dialog(page).getByTestId('request-now')).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ stack }) => {
  requireLocalStack(stack);
  await fakePost(stack, '/_fake/milestones', {
    repo: REPO,
    milestones: [
      { number: 1, title: 'Sprint 01', state: 'closed', dueOn: `${addDays(TODAY, -5)}T12:00:00Z` },
      { number: 2, title: 'Sprint 02', state: 'open', dueOn: `${addDays(TODAY, 9)}T12:00:00Z` },
      { number: 3, title: 'Sprint 03', state: 'open', dueOn: `${addDays(TODAY, 23)}T12:00:00Z` },
    ],
  });
  await fakePost(stack, '/_fake/issue', {
    repo: REPO,
    number: ISSUE,
    title: 'Web push client: subscribe button, iOS guide, tap',
    author: 'geeera',
    repoOwner: { login: 'geeera', id: 100001 },
    milestone: 'Sprint 02',
  });
  await seed(stack, [REPO]);
});

test.beforeEach(async ({ page }, testInfo) => {
  await page.setViewportSize(
    testInfo.project.name === 'desktop' ? AUDIT_VIEWPORTS.desktop : AUDIT_VIEWPORTS.iphone,
  );
});

test.afterAll(async ({ stack }) => {
  if (stack.fakeURL !== null) {
    await clearFakeMilestones(stack, REPO);
  }
});

for (const { path, isTall, waitFor } of SCREENS) {
  test(`${path} scrolls the document only, never a scroll inside a scroll`, async ({
    page,
    outsideRequests,
  }) => {
    await servePreviews(page, (origin) => outsideRequests.allow(origin));
    await page.goto(path);
    await expect(page.locator('main#tc-main')).toBeVisible();
    // Lists arrive after the shell: wait until the page has stopped growing.
    await page.waitForLoadState('networkidle');
    if (waitFor !== undefined) {
      await expect(page.getByTestId(waitFor)).toBeVisible();
    }
    expect(await strayScrollsOf(page)).toEqual([]);
    expect(await page.evaluate(clippedBlocksOf), 'no block cut off').toEqual([]);
    expect(await sidewaysOverflowOf(page), 'nothing wider than the screen').toEqual([]);
    // The same with wider type: CI's Linux fonts set the #278 link at 372px where macOS sets 342px, so a row that
    // fits by a few pixels on one machine overflows on another. Text must wrap, not rely on the font's width.
    await page.addStyleTag({ content: 'html { letter-spacing: 0.08em; }' });
    expect(await sidewaysOverflowOf(page), 'nothing wider than the screen with wider type').toEqual([]);
    await page.evaluate(() => document.head.lastElementChild?.remove());
    if (isTall) {
      expect(await documentScrolls(page), 'a long screen scrolls the document').toBe(true);
      // What the status-bar tap does on the iPhone: the document goes to the top, and the whole page with it.
      await page.evaluate(() => window.scrollTo({ top: 400 }));
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(400);
      await page.evaluate(() => window.scrollTo({ top: 0 }));
      await expect(page.locator('main#tc-main')).toBeInViewport();
      expect(
        await page.locator('main#tc-main').evaluate((element) => element.getBoundingClientRect().top),
      ).toBeLessThan(200);
    }
  });
}

test('the Commands pane beside a page is a pinned column, not a scroll inside the page', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'the pane sits beside the page on a wide screen only');
  await page.goto('/p/team-console/questions');
  await page.getByTestId('commands-open').click();
  await expect(page.getByTestId('issues-group')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await animationsSettled(page);
  // #507: under the space header the pane used to be a screen tall, its end and its scrollbar's under the bottom edge.
  await expectPinnedOnScreen(page, '#tc-space-commands', 'the Commands pane under the header');
  expect(await strayScrollsOf(page)).toEqual([]);
  expect(await page.evaluate(clippedBlocksOf)).toEqual([]);

  await page.evaluate(() => window.scrollTo({ top: 400 }));
  await expectPinnedOnScreen(page, '#tc-space-commands', 'the Commands pane once the page scrolled');
  expect(await strayScrollsOf(page)).toEqual([]);
});

test('the Commands sheet on the phone: only its body scrolls, nothing cut off', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'the phone opens Commands as a sheet');
  await page.goto('/p/team-console/questions');
  await page.getByTestId('commands-open').click();
  await expect(page.getByTestId('issues-group')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await animationsSettled(page);
  await expectWithinViewport(page, '[role="dialog"]', 'the Commands sheet');
  const regions = await page.evaluate(scrollRegionsOf);
  expect(regions.map((region) => region.name)).toEqual(['div.tc-sheet__body']);
  expect(await page.evaluate(clippedBlocksOf)).toEqual([]);
});

test('the design viewer: nothing outside it scrolls, nothing cut off', async ({ page }) => {
  await openDesignFromCanvas(page, 'team-console', DESIGN_ISSUE);
  await expect(dialog(page)).toBeVisible();
  await page.waitForLoadState('networkidle');
  await animationsSettled(page);
  await expectWithinViewport(page, '[role="dialog"]', 'the design viewer');
  const regions = await page.evaluate(scrollRegionsOf);
  expect(
    regions.filter((region) => !region.isInTopDialog && !region.isOnPannable).map((region) => region.name),
  ).toEqual([]);
  expect(await page.evaluate(clippedBlocksOf)).toEqual([]);
});

test('«Попросить PM» fits the screen: title and actions in view, only its body scrolls, the page is locked', async ({
  page,
}) => {
  await page.goto('/p/team-console/questions');
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => window.scrollTo({ top: 400 }));
  await openRequestForm(page);
  const form = dialog(page);
  // The sheet rises from below the screen: measure where it settles.
  await form.evaluate(async (element) => {
    await Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished));
  });

  await expectWithinViewport(page, '[role="dialog"]', 'the dialog');
  await expect(form.getByRole('heading', { name: new RegExp(`^#${ISSUE} `) })).toBeInViewport({ ratio: 1 });
  await expect(form.getByTestId('request-ok')).toBeInViewport({ ratio: 1 });
  await expect(form.getByRole('button', { name: ru('commands.dialog.cancel') })).toBeInViewport({ ratio: 1 });
  await expect(form.locator('.tc-sheet__body [data-testid="request-ok"]')).toHaveCount(0);

  const regions = await page.evaluate(scrollRegionsOf);
  expect(
    regions.filter((region) => !region.isInTopDialog).map((region) => region.name),
    'nothing outside the dialog scrolls',
  ).toEqual([]);
  expect(regions.every((region) => region.name === 'div.tc-sheet__body')).toBe(true);

  // The page behind holds its place: a wheel over the scrim moves nothing.
  const pageTop = (): Promise<number> =>
    page.evaluate(() => document.querySelector('main')?.getBoundingClientRect().top ?? NaN);
  const before = await pageTop();
  await page.mouse.move(5, 5);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(300);
  expect(await pageTop()).toBe(before);
  await expectAccessible(page, 'Ask the PM form, fitted to the screen');

  // Sending from the footer still submits the form: the button names it.
  await form.getByLabel(ru('commands.request.next', { sprint: 'Sprint 03' })).check();
  await expect(form.getByTestId('request-ok')).toHaveText(ru('commands.request.ok'));
  await form.getByRole('button', { name: ru('commands.dialog.cancel') }).click();
  await expect(page.getByRole('dialog', { name: new RegExp(`^#${ISSUE} `) })).toHaveCount(0);

  // Every sheet closed (the phone's Commands sheet too): the page scrolls again.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await documentScrolls(page)).toBe(true);
  await page.evaluate(() => window.scrollTo({ top: 0 }));
  await page.mouse.wheel(0, 300);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
});

test("the phone's Projects sheet with a long list: Add project and Settings stay in view, only its body scrolls", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== 'iphone',
    "the Projects sheet is the phone's; wide screens have the sidebar",
  );
  // Thirty projects: the registry answer is stretched in the browser, the seeded project is the template.
  await page.route('**/api/v1/projects', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    const fetched = await fetchRoute(route);
    const projects = fetched.json() as Record<string, unknown>[];
    const [first] = projects;
    const extra = Array.from({ length: 30 }, (_, index) => ({
      ...first,
      slug: `extra-${index + 1}`,
      repo: `geeera/extra-${index + 1}`,
      displayName: `Extra project ${index + 1}`,
    }));
    await route.fulfill({ response: fetched.response, json: [...projects, ...extra] });
  });
  await page.goto('/needs-you');
  await page.getByRole('button', { name: ru('shell.openSwitcher') }).click();
  const sheet = dialog(page);
  await expect(sheet.getByText('Extra project 30')).toBeAttached();
  await sheet.evaluate(async (element) => {
    await Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished));
  });

  await expectWithinViewport(page, '[role="dialog"]', 'the Projects sheet');
  const addProject = sheet.locator('.tc-sheet__foot').getByRole('button', { name: ru('shell.addProject') });
  const settings = sheet.locator('.tc-sheet__foot').getByRole('button', { name: ru('shell.settings') });
  await expect(addProject).toBeInViewport({ ratio: 1 });
  await expect(settings).toBeInViewport({ ratio: 1 });

  const regions = await page.evaluate(scrollRegionsOf);
  expect(regions.map((region) => region.name)).toEqual(['div.tc-sheet__body']);
  expect(regions.every((region) => region.isInTopDialog)).toBe(true);

  // At the end of the list the actions are still where they were.
  await sheet
    .locator('.tc-sheet__body')
    .evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
  await expect(sheet.getByText('Extra project 30')).toBeInViewport();
  await expect(addProject).toBeInViewport({ ratio: 1 });
  await expect(settings).toBeInViewport({ ratio: 1 });
  await expectAccessible(page, 'Projects sheet with a long list');
});

test('a page that grows behind an open sheet stays still: the lock does not depend on the height at open', async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== 'iphone',
    "the Projects sheet is the phone's; the lock itself is shared by every sheet",
  );
  // Needs you is short until its data arrives; hold the data back until the sheet is open (#281 QA).
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  for (const pattern of ['**/api/v1/needs-you*', '**/api/v1/projects/*/questions*']) {
    await page.route(pattern, async (route) => {
      await gate;
      await route.fallback();
    });
  }
  await page.goto('/needs-you');
  await expect(page.locator('main#tc-main')).toBeVisible();
  expect(await documentScrolls(page), 'short before the data').toBe(false);

  await page.getByRole('button', { name: ru('shell.openSwitcher') }).click();
  await expect(dialog(page)).toBeVisible();
  release();
  await page.waitForLoadState('networkidle');
  await expect
    .poll(() => page.evaluate(() => document.querySelector('main')?.scrollHeight ?? 0))
    .toBeGreaterThan(page.viewportSize()?.height ?? 0);

  await page.mouse.move(5, 5);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.scrollY), 'the page behind did not move').toBe(0);
  expect(await strayScrollsOf(page)).toEqual([]);
  expect(await documentScrolls(page), 'the document is pinned while the sheet is open').toBe(false);

  // Closed: the page that grew meanwhile scrolls, from where it was.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect(await documentScrolls(page)).toBe(true);
});

// Last in the file: it moves the project onto the console tracker, which the screens above do not expect.
test('a task beside the board is a pinned pane that ends at the screen edge; on the phone it is the page', async ({
  page,
  stack,
}, testInfo) => {
  requireLocalStack(stack);
  await switchToConsoleTracker(testInfo.workerIndex, 'team-console', 'TC');
  const api = await apiClient(stack);
  let task = 0;
  try {
    const sprint = await createSprint(api, 'team-console', addDays(TODAY, 30));
    for (const index of [1, 2, 3, 4, 5, 6]) {
      task = await createItem(api, 'team-console', {
        title: `Answer not saved on a slow network, case ${String(index)}`,
        body: 'On a slow network the answer goes out twice.\n\n'.repeat(30),
        kind: 'bug',
        status: 'approved',
        sprint,
      });
    }
  } finally {
    await api.dispose();
  }

  await page.goto(`/p/team-console/t/${String(task)}`);
  await expect(page.getByRole('heading', { level: 2, name: /case 6$/ })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await animationsSettled(page);
  expect(await page.evaluate(clippedBlocksOf), 'no block cut off').toEqual([]);
  expect(await strayScrollsOf(page)).toEqual([]);
  expect(await sidewaysOverflowOf(page)).toEqual([]);
  if (testInfo.project.name === 'desktop') {
    // #507: the pane started under the space header but was sized from the top of the screen, so its end was cut off.
    await expectPinnedOnScreen(page, 'tc-task-screen', 'the task pane under the header');
    await page.evaluate(() => window.scrollTo({ top: 300 }));
    await expectPinnedOnScreen(page, 'tc-task-screen', 'the task pane once the board scrolled');
    expect(await strayScrollsOf(page)).toEqual([]);
  } else {
    expect(await documentScrolls(page), 'the long task scrolls the document').toBe(true);
  }

  // Find a task exists on the console tracker only: checked here, where the project is on it.
  await page.goto('/p/team-console/find?q=slow');
  await expect(page.getByText(/case 6$/).first()).toBeVisible();
  await animationsSettled(page);
  expect(await strayScrollsOf(page)).toEqual([]);
  expect(await page.evaluate(clippedBlocksOf), 'no block cut off on Find').toEqual([]);
  expect(await sidewaysOverflowOf(page)).toEqual([]);
});
