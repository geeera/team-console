import type { Page } from '@playwright/test';
import type { DecisionImportStatusDto } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { seedSessionOwners, signIn, type SessionOwner } from './support/session-owners';
import { addProject, apiClient, fakePost, runCron, type Stack } from './support/stack';
import { fetchResendingIdleResets } from './support/idle-reset';

/**
 * The one-time import of earlier decisions (#1327 S4), end to end on the local stack: the owner's empty log offers
 * it, the start screen names what is read, a start queues the run, the api's Cron reads the repository's comments
 * from the fake GitHub, and the summary counts what was imported and why the rest was skipped. The comments cover the
 * provenance rule: only the connected owner's numeric id (the stack signs `geeera` in as 100001) and an unedited body
 * count; the same login with another id, an edited answer, a quoted command and a pull request are skipped.
 */

// #1454: "a second run imports nothing twice" asserts on the import the first test already ran (the duplicate
// count, the entries left in the log) — order-dependent by design, so fullyParallel must keep both on one worker.
test.describe.configure({ mode: 'serial' });

const REPO = 'geeera/team-console';
const SLUG = 'team-console';
const OWNER_ID = 100001;
const DAY = 24 * 60 * 60 * 1000;

interface SeededComment {
  readonly issue: number;
  readonly body: string;
  readonly authorId: number;
  readonly daysAgo: number;
  readonly edited?: boolean;
}

// Issues the api's mock also serves (its issue read must answer before the fake's thread is used); #92 is a pull request.
const ISSUES: readonly {
  readonly number: number;
  readonly title: string;
  readonly isPullRequest?: boolean;
}[] = [
  { number: 72, title: 'План к демо 16 октября' },
  { number: 71, title: 'workspace-checks may not run on dev PRs' },
  { number: 62, title: 'Stage owner connection + e2e service identity' },
  { number: 59, title: 'Connect GitHub: owner user access token' },
  { number: 92, title: 'feat(#131): CI state for each open pull request', isPullRequest: true },
];

const COMMENTS: readonly SeededComment[] = [
  { issue: 72, body: '/approve план к демо принят', authorId: OWNER_ID, daysAgo: 30 },
  { issue: 71, body: '/reject не сейчас, вернёмся после демо', authorId: OWNER_ID, daysAgo: 29 },
  // Same login, another account: a login proves nothing.
  { issue: 62, body: '/approve looks right', authorId: 4242, daysAgo: 28 },
  { issue: 59, body: '/approve edited later', authorId: OWNER_ID, daysAgo: 27, edited: true },
  { issue: 62, body: '> /approve looks right\n\nquoting the owner above', authorId: OWNER_ID, daysAgo: 26 },
  { issue: 92, body: '/approve merge it', authorId: OWNER_ID, daysAgo: 25 },
];

async function seedHistory(stack: Stack): Promise<void> {
  const cleared = await fetchResendingIdleResets(
    `${stack.fakeURL ?? ''}/_fake/issues?repo=${encodeURIComponent(REPO)}`,
    { method: 'DELETE' },
  );
  expect(cleared.ok).toBe(true);
  for (const issue of ISSUES) {
    await fakePost(stack, '/_fake/issue', {
      repo: REPO,
      number: issue.number,
      title: issue.title,
      author: 'geeera',
      repoOwner: { login: 'geeera', id: 100001 },
      ...(issue.isPullRequest === true ? { isPullRequest: true } : {}),
    });
  }
  const now = Date.now();
  for (const comment of COMMENTS) {
    const createdAt = now - comment.daysAgo * DAY;
    await fakePost(stack, '/_fake/comment', {
      repo: REPO,
      number: comment.issue,
      body: comment.body,
      author: 'geeera',
      authorId: comment.authorId,
      createdAt,
      ...(comment.edited === true ? { updatedAt: createdAt + DAY } : {}),
    });
  }
}

/**
 * The status read the screen makes, captured from the wire (the body the console really got). The body is read once
 * and handed to `fulfill`, so the browser gets the same bytes the spec parsed.
 */
async function captureStatus(page: Page): Promise<() => DecisionImportStatusDto | null> {
  let latest: DecisionImportStatusDto | null = null;
  await page.route(`**/api/v1/projects/${SLUG}/decisions/import`, async (route) => {
    const response = await route.fetch();
    const body = await response.body();
    if (route.request().method() === 'GET' && response.ok()) {
      latest = JSON.parse(body.toString('utf8')) as DecisionImportStatusDto;
    }
    await route.fulfill({ response, body });
  });
  return () => latest;
}

// The run records who asked (`imports.requested_by`, a `users` row): a signed-in owner of the account.
let owner: SessionOwner;

test.beforeAll(async ({ stack }) => {
  requireLocalStack(stack);
  [owner] = (await seedSessionOwners(stack, ['geeera'])) as [SessionOwner];
  const api = await apiClient(stack);
  try {
    await addProject(api, REPO);
  } finally {
    await api.dispose();
  }
  await seedHistory(stack);
});

test.beforeEach(async ({ page }) => {
  await signIn(page.context(), owner);
});

// The screens keep reading the status after the last assertion; a read still in `captureStatus` when the context
// closes finds its response disposed (#1487). Nothing reads the capture past this point, so drop those late calls.
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test.afterAll(async ({ stack }) => {
  // Later specs on this worker seed their own threads; leave none of these behind.
  await fetchResendingIdleResets(`${stack.fakeURL ?? ''}/_fake/issues?repo=${encodeURIComponent(REPO)}`, {
    method: 'DELETE',
  });
});

test('the owner imports earlier decisions from GitHub and reads what was skipped', async ({
  page,
  stack,
}, testInfo) => {
  const status = await captureStatus(page);

  await page.goto('/decisions');
  const cta = page.getByTestId('decisions-import-cta');
  await expect(cta).toHaveText(ru('decisions.empty.importCta'));
  await cta.click();
  await expect(page).toHaveURL(/\/decisions\/import$/);
  await expect(page.getByRole('heading', { level: 1, name: ru('decisions.import.title') })).toBeVisible();

  const start = page.getByTestId('import-start');
  await expect(start).toContainText(ru('decisions.import.reads', { login: 'geeera' }));
  await expect(page.getByTestId('import-project')).toHaveCount(1);
  await expect(page.getByTestId('import-project').getByRole('checkbox')).toBeChecked();
  await expectAccessible(page, 'Decision import: start');
  await page.screenshot({ path: testInfo.outputPath('import-start.png'), fullPage: true });

  await page.getByTestId('import-begin').click();
  await expect(page.getByTestId('import-progress')).toBeVisible();
  await expect(page.getByTestId('import-row')).toHaveAttribute('data-state', 'queued');
  await expect(page.getByTestId('import-stop')).toBeVisible();
  await expectAccessible(page, 'Decision import: progress');
  await page.screenshot({ path: testInfo.outputPath('import-progress.png'), fullPage: true });

  await runCron(stack, new Date());
  await page.reload();

  const done = page.getByTestId('import-done');
  await expect(done).toContainText(ru('decisions.import.doneTitle', { n: 2 }));
  await expect(done).toContainText(ru('decisions.import.doneBody', { read: 6, skipped: 4 }));
  const skipped = page.getByTestId('import-skipped');
  await expect(skipped.getByRole('row', { name: ru('decisions.import.skipped.otherAuthor') })).toContainText(
    '1',
  );
  // The edited row discloses its comments, so it is found by its disclosure rather than its name.
  const editedRow = skipped.locator('tbody tr', { has: page.getByTestId('import-samples-edited') });
  await expect(editedRow).toContainText(ru('decisions.import.skipped.edited'));
  await expect(editedRow.locator('td')).toHaveText('1');
  await expect(skipped.getByRole('row', { name: ru('decisions.import.skipped.notAnswer') })).toContainText(
    '1',
  );
  await expect(skipped.getByRole('row', { name: ru('decisions.import.skipped.pullRequest') })).toContainText(
    '1',
  );
  await expect(skipped.locator('thead')).toContainText(ru('decisions.import.skippedCount'));
  const edited = page.getByTestId('import-samples-edited');
  await edited.locator('summary').click();
  // «{{key}} · {{date}} ↗»: the arrow is decoration, the repository the link's title.
  await expect(edited.getByRole('link', { name: /^#59 · \d{1,2} \S+$/ })).toHaveAttribute(
    'href',
    new RegExp(`^https://github\\.com/${REPO}/issues/59#issuecomment-\\d+$`),
  );
  await expectAccessible(page, 'Decision import: done');
  await page.screenshot({ path: testInfo.outputPath('import-done.png'), fullPage: true });

  const read = status();
  expect(read?.import).toMatchObject({
    project: SLUG,
    state: 'done',
    error: null,
    stats: {
      read: 6,
      imported: 2,
      skipped: { 'not-owner': 1, edited: 1, 'no-command': 1, 'pull-request': 1 },
    },
  });

  await page.getByTestId('import-open-log').click();
  await expect(page).toHaveURL(/\/decisions$/);
  const entries = page.getByTestId('decision-entry');
  await expect(entries).toHaveCount(2);
  await expect(entries.first()).toContainText('не сейчас, вернёмся после демо');
  await expect(entries.getByTestId('decision-imported')).toHaveCount(2);
  // Imported, nothing left to import: neither the banner nor the empty state's offer.
  await expect(page.getByTestId('import-banner')).toHaveCount(0);
});

test('a second run imports nothing twice', async ({ page, stack }) => {
  const status = await captureStatus(page);
  await page.goto('/decisions/import');
  await expect(page.getByTestId('import-done')).toBeVisible();
  const response = await page.request.post(`/api/v1/projects/${SLUG}/decisions/import`, {
    data: {},
    headers: { 'Sec-Fetch-Site': 'same-origin' },
  });
  expect(response.status()).toBe(202);
  await runCron(stack, new Date());
  await page.reload();
  await expect(page.getByTestId('import-done')).toContainText(ru('decisions.import.doneTitle', { n: 0 }));
  expect(status()?.import?.stats).toMatchObject({
    read: 6,
    imported: 0,
    skipped: { duplicate: 2, 'not-owner': 1, edited: 1, 'no-command': 1, 'pull-request': 1 },
  });
  await page.goto('/decisions');
  await expect(page.getByTestId('decision-entry')).toHaveCount(2);
});
