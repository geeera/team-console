import { OWNER_ACCOUNT_ID } from '@shared/contracts';
import type { Locator, Page, Request } from '@playwright/test';
import { expect, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { apiClient, archiveProject, seed } from './support/stack';

/** The spaces shell (#23, finding #96): switching projects keeps each one's place, unknown spaces say so. */

const isPhone = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 900;

/** A project's row in the switcher, a link (#1517); its name may be followed by the Needs you badge. */
const projectRow = (scope: Locator, name: string): Locator =>
  scope.getByRole('link', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`) });

/** The project switcher: the sidebar on a wide screen, the Projects sheet behind the top bar on the phone. */
async function switchTo(page: Page, name: string): Promise<void> {
  if (isPhone(page)) {
    await page.getByRole('button', { name: ru('shell.openSwitcher') }).click();
    await projectRow(page.getByRole('dialog'), name).click();
    await expect(page.getByRole('dialog')).toBeHidden();
  } else {
    await projectRow(page.getByRole('navigation', { name: ru('shell.nav') }), name).click();
  }
}

// Only the document scrolls (#274): its scrolling element is <html>.
const pageScroller = (page: Page) => page.locator('html');

const TEAM_STATUS = '/api/v1/projects/team-console/team/status';

/** The key of the person's UI state on this device (`PERSISTED_STATE_NAME`), which names its reader. */
const stateKeyOf = (page: Page): Promise<string> =>
  page.evaluate(() => `tc.person.${localStorage.getItem('tc.reader.v1') ?? ''}.state.v1`);

/** Writes a project's saved last section directly into storage, as an older app version would have. */
async function setLastPath(page: Page, slug: string, lastPath: string): Promise<void> {
  await page.evaluate(
    ([key, slug, lastPath]) => {
      const raw = localStorage.getItem(key);
      const state =
        raw !== null
          ? JSON.parse(raw)
          : { version: 1, activeSlug: null, pinned: [], collapsed: false, projects: {} };
      const project = state.projects[slug] ?? { lastPath: '', scroll: {}, chatDraft: '' };
      state.projects[slug] = { ...project, lastPath };
      localStorage.setItem(key, JSON.stringify(state));
    },
    [await stateKeyOf(page), slug, lastPath] as const,
  );
}

async function lastPathOf(page: Page, slug: string): Promise<string | undefined> {
  return page.evaluate(
    ([key, slug]) => {
      const raw = localStorage.getItem(key);
      const state = raw !== null ? JSON.parse(raw) : null;
      return state?.projects[slug]?.lastPath;
    },
    [await stateKeyOf(page), slug] as const,
  );
}

test.describe('with two active projects', () => {
  test.beforeAll(async ({ stack }) => {
    requireLocalStack(stack);
    await seed(stack, ['geeera/team-console', 'geeera/private-product']);
  });

  test('Settings shows the connection and no project list; All projects shows them as cards (#194, #1423 O2)', async ({
    page,
  }) => {
    await page.goto('/settings');
    await expect(page.getByRole('heading', { level: 1, name: ru('settings.title') })).toBeVisible();
    await expect(page.getByTestId('gh-connected')).toContainText('geeera');
    await expect(page.getByTestId('project-list')).toHaveCount(0);

    await page.goto('/overview');
    await expect(page.getByTestId('overview-row')).toHaveCount(2);
    await expect(page.locator('[data-testid="overview-row"][data-project="team-console"]')).toBeVisible();
    await expect(page.locator('[data-testid="overview-row"][data-project="private-product"]')).toBeVisible();
    // Already in the console: not listed again where projects are added.
    await page.getByTestId('overview-github-line').click();
    await expect(page.getByTestId('repos-addable')).toBeVisible();
    await expect(page.getByTestId('repos-registered')).toHaveCount(0);
  });

  test('A → B → A restores the screen and its scroll position', async ({ page }) => {
    await page.goto('/p/team-console/questions');
    await expect(page.locator('li[data-number="72"]')).toBeVisible();
    const scrollable = await pageScroller(page).evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(scrollable, 'the questions list must be long enough to scroll').toBeGreaterThan(300);
    await pageScroller(page).evaluate((el) => el.scrollTo({ top: 300 }));
    await expect.poll(() => pageScroller(page).evaluate((el) => el.scrollTop)).toBe(300);

    await switchTo(page, 'private-product');
    await expect(page).toHaveURL(/\/p\/private-product\//);
    await expect.poll(() => pageScroller(page).evaluate((el) => el.scrollTop)).toBe(0);

    await switchTo(page, 'team-console');
    await expect(page).toHaveURL(/\/p\/team-console\/questions$/);
    await expect(page.locator('li[data-number="72"]')).toBeVisible();
    await expect.poll(() => pageScroller(page).evaluate((el) => el.scrollTop)).toBe(300);
  });

  // Questions is the default section, so a switch back that lands on it proves nothing: Artifacts is a screen only
  // the saved last path can bring back (#147). The chat draft is not part of this: Chat is a placeholder (#203).
  test('A → B → A returns to the last screen when it is not the default section', async ({ page }) => {
    // Reached by the tab, as the owner does: a first load straight onto a section can run before the project list
    // has arrived, and the shell then has no active project to remember the screen for.
    await page.goto('/p/team-console/questions');
    await expect(page.locator('li[data-number="72"]')).toBeVisible();
    await page.getByRole('link', { name: ru('space.artifacts') }).click();
    await expect(page).toHaveURL(/\/p\/team-console\/artifacts$/);

    await switchTo(page, 'private-product');
    await expect(page).toHaveURL(/\/p\/private-product\//);

    await switchTo(page, 'team-console');
    await expect(page).toHaveURL(/\/p\/team-console\/artifacts$/);
  });

  // The chat tab is on since #17 (`CHAT_TAB_ENABLED`, #203): every way to reach it opens the thread.
  test('the chat tab is shown; its deep link, its saved last section and the switcher all open the chat', async ({
    page,
  }) => {
    await page.goto('/p/team-console/questions');
    await expect(page.getByRole('link', { name: ru('space.chat') })).toHaveCount(1);

    // A typed URL, an old bookmark or the `pm-reply` push: the thread, no error screen.
    await page.goto('/p/team-console/chat');
    await expect(page).toHaveURL(/\/p\/team-console\/chat$/);
    await expect(page.getByTestId('chat-empty')).toBeVisible();
    await expect(page.getByTestId('chat-field')).toBeVisible();

    // A `lastPath` of `chat`: app start opens it and keeps it (the store debounces its write, hence the poll).
    await setLastPath(page, 'team-console', 'chat');
    await page.goto('/');
    await expect(page).toHaveURL(/\/p\/team-console\/chat$/);
    await expect.poll(() => lastPathOf(page, 'team-console')).toBe('chat');

    // The switcher reopening a saved `chat` section behaves the same way.
    await switchTo(page, 'private-product');
    await setLastPath(page, 'team-console', 'chat');
    await switchTo(page, 'team-console');
    await expect(page).toHaveURL(/\/p\/team-console\/chat$/);
    await expect.poll(() => lastPathOf(page, 'team-console')).toBe('chat');
  });

  test('shell screens send only bodiless GETs: projects, needs-you, the overview and the open space team status', async ({
    page,
  }) => {
    const sent: Request[] = [];
    const statusCodes: number[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.startsWith('/api')) {
        sent.push(request);
      }
    });
    page.on('response', (response) => {
      if (new URL(response.url()).pathname === TEAM_STATUS) {
        statusCodes.push(response.status());
      }
    });
    for (const path of [
      '/overview',
      '/needs-you',
      '/p/team-console/chat',
      '/p/team-console/artifacts',
      '/p/nope/demo',
    ]) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
    }

    // A project space reads its team status for the paused banner and the Commands panel (#114); an unknown one does not.
    // All projects reads its one overview request (#27).
    const allowed = new Set([
      'GET /api/v1/projects',
      'GET /api/v1/needs-you',
      // With the overview hero's merged figures in it (#1257, #1299): no read of their own.
      'GET /api/v1/overview',
      // All projects' GitHub line (#194, #1423 O2): the connection, then the installation's repositories.
      'GET /api/v1/github/connection',
      'GET /api/v1/github/installation/repositories',
      `GET ${TEAM_STATUS}`,
      // The Artifacts canvas reads the design board in one call (#780 S5).
      'GET /api/v1/projects/team-console/designs/board',
      // The chat reads its thread, the PM's turn, the caller's role in the project's account and, for the owner, the
      // account's runners (when a paused runner claims again, #17 / #571).
      'GET /api/v1/projects/team-console/chat',
      'GET /api/v1/projects/team-console/chat/status',
      // Whether files are on here (#1555): the paperclip shows only then, and stage and production have them off, so the
      // composer cannot wait for the owner's first press to ask.
      'GET /api/v1/projects/team-console/attachments/limits',
      // The rails beside it (#1643): what waits for the owner, and the team's run.
      'GET /api/v1/projects/team-console/questions',
      'GET /api/v1/projects/team-console/orchestration/run',
      'GET /api/v1/accounts',
      `GET /api/v1/accounts/${OWNER_ACCOUNT_ID}/runners`,
      // The app's environment for the window title, the iOS Home Screen title and the shell mark (#237), once per load.
      'GET /api/v1/healthz',
      // The shell's notices entry and badge (#793 slice 5).
      'GET /api/v1/notices',
    ]);
    // The canvas reads a live design's manifest and the screens' bytes (#277, #780 S5), GETs too.
    const designRead = /^GET \/api\/v1\/projects\/team-console\/designs\/\d+(?:\/[0-9a-f]{40,64}\/file)?$/;
    const seen = sent.map((request) => `${request.method()} ${new URL(request.url()).pathname}`);
    expect(
      seen.filter((call) => !allowed.has(call) && !designRead.test(call)),
      'requests outside the allow-list',
    ).toEqual([]);
    expect(seen).toContain('GET /api/v1/projects');
    expect(statusCodes, 'team status reads must reach the api and succeed').not.toEqual([]);
    expect(
      statusCodes.filter((code) => code !== 200),
      'team status answers other than 200',
    ).toEqual([]);
    // The design file route names the screen in `?path=` (#277), and the overview read the device's `tz` (#1299);
    // both are still bodiless reads.
    expect(
      sent.filter((request) => {
        const url = new URL(request.url());
        const isDesignFile = url.pathname.endsWith('/file') && designRead.test(`GET ${url.pathname}`);
        const isOverview = url.pathname === '/api/v1/overview' && request.method() === 'GET';
        return request.postDataBuffer() !== null || (url.search !== '' && !isDesignFile && !isOverview);
      }),
      'requests with a body or a query',
    ).toEqual([]);
  });
});

test.describe('with an archived project', () => {
  test.beforeAll(async ({ stack }) => {
    requireLocalStack(stack);
    await seed(stack, ['geeera/team-console', 'geeera/private-product']);
    const api = await apiClient(stack);
    try {
      await archiveProject(api, 'private-product');
    } finally {
      await api.dispose();
    }
  });

  test('its space shows "project not found" and the switcher no longer offers it', async ({ page }) => {
    await page.goto('/p/private-product/board');
    await expect(page.getByRole('heading', { name: ru('notFound.projectTitle') })).toBeAttached();
    await expect(page.getByText(ru('notFound.projectHint', { slug: 'private-product' }))).toBeVisible();

    await page.getByTestId('not-found-back').click();
    await expect(page).not.toHaveURL(/private-product/);
    if (isPhone(page)) {
      await page.getByRole('button', { name: ru('shell.openSwitcher') }).click();
    }
    const switcher = isPhone(page)
      ? page.getByRole('dialog')
      : page.getByRole('navigation', { name: ru('shell.nav') });
    await expect(projectRow(switcher, 'team-console')).toBeVisible();
    await expect(projectRow(switcher, 'private-product')).toHaveCount(0);
  });
});
