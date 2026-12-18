import type { Page } from '@playwright/test';
import type { NeedsYouDto, TeamState, TeamStatusDto } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { seed } from './support/stack';
import { fetchRoute, forwarded } from './support/route-body';

/**
 * #1423 C1/C3 on the mock stack (team-console with a sprint, private-product without one and with project.yml that
 * still needs setup). With nothing waiting, «Ждут вас» is caught up: «Всё отвечено», why, the setup row as an
 * actionable row and one line per team from the All projects read — not a dark strip on an empty canvas. A project's
 * empty Questions checks its health first and never says the team is at work while it still needs setup.
 */

const NEEDS_YOU = '**/api/v1/needs-you';

test.beforeAll(async ({ stack }) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console', 'geeera/private-product']);
});

/** The stack's own Needs-you read with its cards taken out: every project's rows stay as the Worker reports them. */
async function serveNoQuestions(page: Page): Promise<void> {
  await page.route(NEEDS_YOU, async (route) => {
    const fetched = await fetchRoute(route);
    const body = fetched.json() as NeedsYouDto;
    await route.fulfill({ response: fetched.response, json: { ...body, items: [] } });
  });
}

test('an empty «Ждут вас» is caught up: why, the setup row, and what each team is doing', async ({
  page,
}) => {
  await serveNoQuestions(page);
  await page.goto('/needs-you');

  const panel = page.getByTestId('caught-up');
  // «Всё отвечено» heads the panel; «Что делают команды» is a section under it.
  await expect(panel.getByRole('heading', { level: 2, name: ru('needsYou.caughtUp.title') })).toBeVisible();
  await expect(panel.getByRole('heading', { level: 3, name: ru('needsYou.caughtUp.teams') })).toBeVisible();
  await expect(page.getByTestId('empty')).toHaveCount(0);
  await expect(panel).toContainText(ru('needsYou.caughtUp.bodyAttention'));
  // The setup warning is an actionable row inside the panel, not a strip above an empty canvas.
  const setup = panel.locator('[data-testid="project-setup"][data-project="private-product"]');
  await expect(setup).toBeVisible();
  await expect(setup).toHaveAttribute('href', /.+/);
  await expect(page.getByTestId('lead')).toHaveCount(0);
  await expect(page.getByTestId('desk-stamp')).toHaveCount(0);

  const teams = panel.getByTestId('caught-up-teams');
  await expect(teams.getByRole('link')).toHaveCount(2);
  const tc = teams.locator('[data-project="team-console"]');
  await expect(tc.getByRole('link')).toHaveAttribute('href', '/p/team-console/board');
  await expect(tc.getByTestId('caught-up-sprint')).toContainText(/Sprint/);
  await expect(teams.locator('[data-project="private-product"]').getByTestId('caught-up-sprint')).toHaveText(
    ru('overview.noSprint'),
  );

  // The panel starts at the column's left edge, where the page title does; nothing is centred in the frame.
  const [title, block] = [
    await page.getByRole('heading', { level: 1 }).boundingBox(),
    await panel.boundingBox(),
  ];
  const titleLeft = title?.x ?? 0;
  if ((page.viewportSize()?.width ?? 0) >= 900) {
    expect(Math.abs((block?.x ?? 0) - titleLeft)).toBeLessThanOrEqual(1);
  }
  await expectAccessible(page, 'Needs you, caught up');

  await tc.getByRole('link').click();
  await expect(page).toHaveURL(/\/p\/team-console\/board$/);
});

test('a project that needs setup: its empty Questions puts the setup first, never «Команды работают»', async ({
  page,
}) => {
  await page.goto('/p/private-product/questions');

  const empty = page.getByTestId('empty');
  await expect(empty).toHaveAttribute('data-health', 'setup');
  await expect(empty).toContainText(ru('questions.empty.setupTitle'));
  await expect(empty).toContainText(ru('questions.empty.setupBody'));
  await expect(empty.getByTestId('empty-setup')).toContainText(ru('questions.empty.openSetup'));
  await expect(page.getByText(ru('needsYou.emptyHint'))).toHaveCount(0);
  await expectAccessible(page, 'Questions, empty, project needs setup');
});

test('#1423 S9a C3: a paused or failing team’s empty Questions says so with where to act, never «Команды работают»', async ({
  page,
}) => {
  let state: TeamState = 'paused-by-owner';
  // The stack's own reads, with no questions and the team's state as the case needs it.
  await page.route('**/api/v1/projects/team-console/questions', async (route) => {
    const fetched = await fetchRoute(route);
    await route.fulfill({ response: fetched.response, json: { ...(fetched.json() as object), items: [] } });
  });
  await page.route('**/api/v1/projects/team-console/team/status', async (route) => {
    const fetched = await fetchRoute(route);
    await route.fulfill({
      response: fetched.response,
      json: { ...(fetched.json() as TeamStatusDto), state },
    });
  });

  await page.goto('/p/team-console/questions');
  const empty = page.getByTestId('empty');
  await expect(empty).toHaveAttribute('data-health', 'paused');
  await expect(empty).toContainText(ru('questions.empty.pausedTitle'));
  const action = empty.getByTestId('empty-hold-action');
  await expect(action).toHaveText(ru('questions.empty.openRuns'));
  await expect(page.getByText(ru('needsYou.emptyHint'))).toHaveCount(0);
  await expectAccessible(page, 'Questions, empty, team paused');

  state = 'paused-by-team';
  await page.reload();
  await expect(empty).toHaveAttribute('data-health', 'failing');
  await expect(empty).toContainText(ru('questions.empty.failingTitle'));
  await expect(page.getByText(ru('needsYou.emptyHint'))).toHaveCount(0);
  await action.click();
  await expect(page).toHaveURL(/\/p\/team-console\/board/);
});

/** The stack's own Questions read with nothing in it, so the project's empty state shows. */
async function serveNoProjectQuestions(page: Page): Promise<void> {
  await page.route('**/api/v1/projects/team-console/questions', async (route) => {
    const fetched = await fetchRoute(route);
    await route.fulfill({ response: fetched.response, json: { ...(fetched.json() as object), items: [] } });
  });
}

test('#1423 S9b C3: before the team status is read the empty Questions stay neutral, then say the team is at work', async ({
  page,
}) => {
  await serveNoProjectQuestions(page);
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let isAnswered = false;
  await page.route('**/api/v1/projects/team-console/team/status', async (route) => {
    await held;
    const fetched = await fetchRoute(route);
    await route.fulfill({
      response: fetched.response,
      json: { ...(fetched.json() as TeamStatusDto), state: 'running' },
    });
    isAnswered = true;
  });

  await page.goto('/p/team-console/questions');
  const empty = page.getByTestId('empty');
  await expect(empty).toContainText(ru('questions.empty.hint'));
  await expect(page.getByText(ru('needsYou.emptyHint'))).toHaveCount(0);
  expect(isAnswered, 'the status read is still held').toBe(false);
  await expectAccessible(page, 'Questions, empty, team status not read yet');

  release();
  await expect(empty).toContainText(ru('needsYou.emptyHint'));
  await expect(empty).not.toContainText(ru('questions.empty.hint'));
});

test('#1423 S9b C3: a failed team status read keeps the empty Questions neutral for good', async ({
  page,
}) => {
  await serveNoProjectQuestions(page);
  let polls = 0;
  await page.route(NEEDS_YOU, async (route) => {
    const fetched = await fetchRoute(route);
    await route.fulfill(forwarded(fetched));
    polls += 1;
  });
  let reads = 0;
  await page.route('**/api/v1/projects/team-console/team/status', async (route) => {
    reads += 1;
    await route.fulfill({
      status: 503,
      contentType: 'application/problem+json',
      json: { type: 'about:blank', title: 'Unavailable', status: 503 },
    });
  });

  await page.goto('/p/team-console/questions');
  const empty = page.getByTestId('empty');
  // Both reads have landed: the project's health is known, its team's state is not.
  await expect.poll(() => reads).toBeGreaterThan(0);
  await expect.poll(() => polls).toBeGreaterThan(0);
  await expect(empty).toContainText(ru('questions.empty.hint'));
  await expect(page.getByText(ru('needsYou.emptyHint'))).toHaveCount(0);
  await expectAccessible(page, 'Questions, empty, team status failed');
});
