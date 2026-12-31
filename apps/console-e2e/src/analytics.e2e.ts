import { randomBytes } from 'node:crypto';
import type { Locator, Page, TestInfo } from '@playwright/test';
import { contrast } from '@console/shared/ui/testing';
import { OWNER_ACCOUNT_ID, type AnalyticsDto, type AnalyticsItemsDto } from '@shared/contracts';
import { seedConsoleProjects } from './support/console-project';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { copyIn, ru } from './support/i18n';
import { seedSessionMember, signIn } from './support/session-owners';
import { apiClient, seed, useApiKey, type Stack } from './support/stack';
import { createSprint, localD1, sqlText } from './support/tracker-seed';
import { pickOption } from './support/select';
import { switchLanguage } from './support/language';
import { wordsBrokenIn } from './support/word-breaks';
import { pressTopBarAction } from './support/top-bar';
import { fetchRoute, forwarded } from './support/route-body';

/**
 * The analytics page (#783 S5, #1165) on the real local stack at 1440 px (desktop) and 390 px (iphone), over three
 * projects seeded in D1 as the runner, the hooks Worker and the plugin would have written them: a console-tracker
 * project on an API key, a console-tracker project on a subscription and a GitHub-tracker project. The owner reaches
 * the page from every entry point, switches scope and range through the URL, splits spend by project, swaps every
 * card to tables and opens the rows behind a bar, a tile, a queue point and a sprint (#1228). A member sees the same numbers with no money and no
 * runner name, in the DOM, in what a screen reader hears or on the wire. The ranked rows are keyboard stops with a
 * summary, and the empty state's button reads in the light theme (#1221). Every state checked passes axe.
 */

const API_KEY = { slug: 'team-console', prefix: 'TC' } as const;
const SUBSCRIPTION = { slug: 'design-board', prefix: 'DB' } as const;
const GITHUB = 'private-product';
const REPOS = [`geeera/${API_KEY.slug}`, `geeera/${SUBSCRIPTION.slug}`, `geeera/${GITHUB}`];
const RUNNER_NAME = 'studio-e2e-runner';
const PAGE = '/analytics';
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const isPhone = (testInfo: TestInfo): boolean => testInfo.project.name !== 'desktop';
const iso = (msAgo: number): string => new Date(Date.now() - msAgo).toISOString();
const base64url = (bytes: number): string => randomBytes(bytes).toString('base64url');

let ids = 0;
/** A ULID-shaped id the CHECKs accept; `tag` keeps the kinds apart for a reader of the database. */
function idOf(tag: 'RN' | 'JB' | 'VD'): string {
  ids += 1;
  return `01E2E1165${tag}${String(ids).padStart(15, '0')}`;
}

const values = (...cells: readonly (string | number | null)[]): string =>
  cells
    .map((cell) => (cell === null ? 'NULL' : typeof cell === 'number' ? String(cell) : sqlText(cell)))
    .join(', ');

interface Runner {
  readonly id: string;
  readonly qaKey: number;
}

function runnerSql(): { readonly sql: string; readonly runner: Runner } {
  const id = idOf('RN');
  const jwk = (): string => JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: base64url(32) });
  const qaKey = 11_650;
  return {
    runner: { id, qaKey },
    sql: `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, version, enrolled_at, project_scope)
       VALUES (${values(id, OWNER_ACCOUNT_ID, RUNNER_NAME, jwk(), 'user', '0.3.0', iso(40 * DAY_MS), 'all')});
     INSERT INTO role_keys (id, runner_id, role, public_key_jwk, thumbprint, created_at)
       VALUES (${values(qaKey, id, 'qa', jwk(), base64url(32), iso(40 * DAY_MS))});`,
  };
}

/** A finished job of the runner, with the cost its finish reported. */
function jobSql(
  slug: string,
  runner: Runner,
  job: { kind: 'task' | 'review'; role: string; payload: object; finishedAgo: number; usd: number },
): { readonly id: string; readonly sql: string } {
  const id = idOf('JB');
  const result = JSON.stringify({ metrics: { total_cost_usd: job.usd } });
  return {
    id,
    sql: `INSERT INTO jobs (id, account_id, project_slug, kind, role, payload, requested_by, state, runner_id,
         created_at, started_at, finished_at, result)
       VALUES (${values(
         id,
         OWNER_ACCOUNT_ID,
         slug,
         job.kind,
         job.role,
         JSON.stringify(job.payload),
         'owner',
         'finished',
         runner.id,
         iso(job.finishedAgo + 2 * HOUR_MS),
         iso(job.finishedAgo + 2 * HOUR_MS),
         iso(job.finishedAgo),
         result,
       )});`,
  };
}

/** A merged PR as the mirror holds it after 0059: opened and merged times of its own. */
function pullSql(slug: string, number: number, title: string, openedAgo: number, mergedAgo: number): string {
  return `INSERT INTO pull_requests (project_slug, external_id, number, title, head_ref, head_sha, base_ref, state, url,
       ci_state, ci_stale, head_fork, updated_at, synced_at, opened_at, merged_at)
     VALUES (${values(
       slug,
       String(number),
       number,
       title,
       `feature/${String(number)}`,
       'a'.repeat(40),
       'dev',
       'merged',
       `https://github.com/geeera/${slug}/pull/${String(number)}`,
       'success',
       0,
       0,
       iso(mergedAgo),
       iso(mergedAgo),
       iso(openedAgo),
       iso(mergedAgo),
     )});`;
}

/** A signed QA verdict on `pr`, from the review job `job`. */
function verdictSql(
  slug: string,
  pr: number,
  runner: Runner,
  job: string,
  verdict: 'approved' | 'changes-requested',
  head: string,
  ago: number,
): string {
  return `INSERT INTO verdicts (id, account_id, project_slug, pull_request_id, pr_number, head_sha, role, verdict, body,
       body_sha256, job_id, runner_id, role_key_id, payload, signature, nonce, env, issued_at, created_at)
     VALUES (${values(idOf('VD'), OWNER_ACCOUNT_ID, slug)},
       (SELECT id FROM pull_requests WHERE project_slug = ${sqlText(slug)} AND number = ${String(pr)}),
       ${values(pr, head, 'qa', verdict, 'Checked.', 'b'.repeat(64), job, runner.id, runner.qaKey, '{"v":1}')},
       ${values(base64url(64), base64url(16), 'team-console:dev', iso(ago), iso(ago))});`;
}

interface SeedItem {
  readonly number: number;
  readonly pr: number;
  readonly title: string;
  readonly doneAgo: number;
  readonly devUsd: number;
  readonly qaUsd: number;
  /** A QA round asked for changes before the approval. */
  readonly isReworked?: boolean;
}

/**
 * A console-tracker item from approval to merge: approved, started, its PR opened and linked, a developer task and a
 * QA review that cost money, QA's verdicts, merged and done. Items of the open sprint when `sprint` is set.
 */
function itemSql(slug: string, runner: Runner, item: SeedItem, sprint: number | null): string {
  const approved = item.doneAgo + 3 * DAY_MS;
  const started = item.doneAgo + 2 * DAY_MS;
  const opened = item.doneAgo + DAY_MS;
  const itemId = `(SELECT id FROM items WHERE project_slug = ${sqlText(slug)} AND number = ${String(item.number)})`;
  const sprintId =
    sprint === null
      ? 'NULL'
      : `(SELECT id FROM sprints WHERE project_slug = ${sqlText(slug)} AND number = ${String(sprint)})`;
  const event = (kind: string, after: object, ago: number): string =>
    `INSERT INTO item_events (item_id, at, actor_kind, actor, kind, after)
       VALUES (${itemId}, ${values(iso(ago), 'system', 'e2e', kind, JSON.stringify(after))});`;
  const task = jobSql(slug, runner, {
    kind: 'task',
    role: 'dev',
    payload: { items: [item.number] },
    finishedAgo: opened,
    usd: item.devUsd,
  });
  const review = jobSql(slug, runner, {
    kind: 'review',
    role: 'qa',
    payload: { pr: item.pr },
    finishedAgo: item.doneAgo + HOUR_MS,
    usd: item.qaUsd,
  });
  // A review job gives one verdict, so the round before the approval is a job of its own.
  const earlierReview = jobSql(slug, runner, {
    kind: 'review',
    role: 'qa',
    payload: { pr: item.pr },
    finishedAgo: item.doneAgo + 3 * HOUR_MS,
    usd: 0,
  });
  return [
    `INSERT INTO items (project_slug, number, kind, status, tier, sprint_id, title, created_by_kind, created_by,
         created_at, updated_at, approved_at)
       VALUES (${values(slug, item.number, 'feature', 'approved', 'standard')}, ${sprintId},
         ${values(item.title, 'owner', 'owner', iso(approved + DAY_MS), iso(approved), iso(approved))});`,
    event('status', { status: 'in-progress' }, started),
    pullSql(slug, item.pr, item.title, opened, item.doneAgo),
    event('pr-linked', { number: item.pr }, opened),
    task.sql,
    review.sql,
    ...(item.isReworked === true
      ? [
          earlierReview.sql,
          verdictSql(
            slug,
            item.pr,
            runner,
            earlierReview.id,
            'changes-requested',
            'c'.repeat(40),
            item.doneAgo + 3 * HOUR_MS,
          ),
        ]
      : []),
    verdictSql(slug, item.pr, runner, review.id, 'approved', 'a'.repeat(40), item.doneAgo + 2 * HOUR_MS),
    `UPDATE items SET status = 'done', closed_at = ${sqlText(iso(item.doneAgo))}, closed_reason = 'done',
       updated_at = ${sqlText(iso(item.doneAgo))} WHERE id = ${itemId};`,
    event('status', { status: 'done' }, item.doneAgo),
  ].join('\n');
}

/**
 * Merged in 30 days: TC three (two in the last 7), DB one, the GitHub project one; so 5 everywhere over 30 days and 4
 * over 7, 3 and 2 for TC alone. The API-key project has an open sprint.
 */
async function seedAnalytics(stack: Stack, workerIndex: number): Promise<void> {
  await seedConsoleProjects(stack, workerIndex, {
    repos: REPOS,
    consoleProjects: [API_KEY, SUBSCRIPTION],
  });
  const api = await apiClient(stack);
  try {
    await useApiKey(api, API_KEY.slug);
    await createSprint(api, API_KEY.slug, new Date(Date.now() + 7 * DAY_MS).toISOString().slice(0, 10));
  } finally {
    await api.dispose();
  }
  const { sql: runner, runner: seeded } = runnerSql();
  const githubReview = jobSql(GITHUB, seeded, {
    kind: 'review',
    role: 'qa',
    payload: { pr: 301 },
    finishedAgo: 2 * DAY_MS + HOUR_MS,
    usd: 0.75,
  });
  await localD1(
    workerIndex,
    [
      runner,
      itemSql(
        API_KEY.slug,
        seeded,
        { number: 1, pr: 101, title: 'Sign-in page', doneAgo: DAY_MS, devUsd: 4, qaUsd: 0.5 },
        1,
      ),
      itemSql(
        API_KEY.slug,
        seeded,
        {
          number: 2,
          pr: 102,
          title: 'Board filters',
          doneAgo: 2 * DAY_MS,
          devUsd: 6,
          qaUsd: 0.5,
          isReworked: true,
        },
        1,
      ),
      itemSql(
        API_KEY.slug,
        seeded,
        { number: 3, pr: 103, title: 'Export CSV', doneAgo: 20 * DAY_MS, devUsd: 2, qaUsd: 0.5 },
        null,
      ),
      itemSql(
        SUBSCRIPTION.slug,
        seeded,
        { number: 1, pr: 201, title: 'Canvas grid', doneAgo: DAY_MS, devUsd: 3, qaUsd: 0.25 },
        null,
      ),
      pullSql(GITHUB, 301, 'Docs refresh', 3 * DAY_MS, 2 * DAY_MS),
      githubReview.sql,
      verdictSql(GITHUB, 301, seeded, githubReview.id, 'approved', 'a'.repeat(40), 2 * DAY_MS + HOUR_MS / 2),
    ].join('\n'),
  );
}

const scope = (page: Page): Locator => page.getByTestId('analytics-scope');
const range = (page: Page, value: string): Locator =>
  page.getByTestId('analytics-range').getByRole('radio', { name: ru(`analytics.range.${value}`) });
const kpi = (page: Page, id: string): Locator => page.locator(`[data-kpi="${id}"] .mon__value`);
const card = (page: Page, title: string): Locator =>
  page.locator('tc-analytics-card').filter({ has: page.getByRole('heading', { level: 2, name: title }) });
const leadBars = (page: Page): Locator =>
  page.getByRole('group', { name: ru('analytics.delivery.leadTitle') }).getByRole('button');

const isAnalyticsRead = (url: string | URL): boolean => new URL(url).pathname === '/api/v1/analytics';

/**
 * The bodies of the page's reads of the numbers, kept as they pass: a body asked for once the page has rendered can
 * already be gone from the browser (#1250 CI). Route before the navigation that reads.
 */
async function keepAnalyticsAnswers(page: Page): Promise<string[]> {
  const answers: string[] = [];
  await page.route(isAnalyticsRead, async (route) => {
    const fetched = await fetchRoute(route);
    answers.push(fetched.text());
    await route.fulfill(forwarded(fetched));
  });
  return answers;
}

/**
 * The lead-time bar of the newest merge (TC-1, a day ago), found in the buckets of the answer the page shows: which
 * bar holds «yesterday» depends on the zone and the hour the Worker counted in, never on the browser's clock (#1221).
 */
async function newestMergeBar(page: Page, answers: readonly string[]): Promise<Locator> {
  const latest = answers.at(-1);
  expect(latest, 'the page read the numbers').toBeDefined();
  const dto = JSON.parse(latest ?? '{}') as AnalyticsDto;
  const buckets = dto.delivery?.leadTime ?? [];
  const newest = buckets.map((bucket) => bucket.items > 0).lastIndexOf(true);
  expect(newest, 'a lead-time bucket with merged items').toBeGreaterThanOrEqual(0);
  const bars = leadBars(page);
  await expect(bars).toHaveCount(buckets.length);
  return bars.nth(newest);
}

/** The drill-down's title for one bucket: «Задачи, влитые <day>». */
const drillTitle = new RegExp(`^${ru('analytics.drill.title.lead-time', { when: '' })}\\S`);

/** The page has numbers: the monitor is up and the merged tile counts. */
async function loaded(page: Page, merged: number): Promise<void> {
  await expect(page.getByTestId('analytics-loading')).toHaveCount(0);
  await expect(kpi(page, 'merged')).toHaveText(String(merged));
}

test.beforeEach(({ stack }) => {
  requireLocalStack(stack);
});

/** The project's analytics entry: its header on a Mac, the top bar's «Ещё» on the phone (#1423 S8). */
async function openProjectAnalytics(page: Page, testInfo: TestInfo): Promise<void> {
  if (isPhone(testInfo)) {
    await pressTopBarAction(page, 'project-analytics', 'analytics.projectLink');
  } else {
    await page.getByTestId('project-analytics').click();
  }
}

test('the owner reaches analytics from the nav, the project and the run, and the URL drives scope and range', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(90_000);
  await seedAnalytics(stack, testInfo.workerIndex);

  // 1. The account entry: the sidebar on a Mac, the projects sheet on the phone.
  await page.goto('/overview');
  if (isPhone(testInfo)) {
    await page.getByRole('button', { name: ru('shell.openSwitcher') }).click();
    await page
      .getByRole('dialog')
      .getByRole('link', { name: ru('shell.analytics') })
      .click();
  } else {
    await page.getByTestId('sidebar-analytics').click();
  }
  await expect(page).toHaveURL(/\/analytics\?range=30d$/);
  await loaded(page, 5);
  await expect(scope(page)).toHaveAttribute('data-value', '');
  // #1423 S9a (E2): the scope is a filter chip named by its label, «Что считать: Все».
  await expect(page.getByRole('combobox', { name: ru('analytics.scopeLabel') })).toHaveText(
    `${ru('ui.select.chipLabel', { label: ru('analytics.scopeLabel') })} ${ru('ui.select.all')}`,
  );
  // #1439: the chip is named once by its label, not «Что считать:, Что считать: Все».
  await expect(page.getByRole('combobox', { name: ru('analytics.scopeLabel') })).toHaveAccessibleName(
    ru('analytics.scopeLabel'),
  );
  // «Спринт» is a project's: every project together has none.
  await expect(range(page, 'sprint')).toHaveCount(0);
  await expectAccessible(page, 'Analytics, every project');

  // 2. Range and scope: each one is in the URL and changes the numbers.
  await range(page, '7d').check();
  await expect(page).toHaveURL(/\/analytics\?range=7d$/);
  await loaded(page, 4);
  await pickOption(scope(page), API_KEY.slug);
  await expect(page).toHaveURL(new RegExp(`/analytics\\?project=${API_KEY.slug}&range=7d$`));
  await loaded(page, 2);
  await range(page, '30d').check();
  await loaded(page, 3);
  await expect(range(page, 'sprint')).toHaveCount(1);
  await range(page, 'sprint').check();
  await expect(page).toHaveURL(new RegExp(`/analytics\\?project=${API_KEY.slug}&range=sprint$`));
  await expect(page.getByTestId('analytics-loading')).toHaveCount(0);
  await expect(page.locator('.mon__caption')).toContainText(ru('analytics.caption.sprint', { n: 1 }));
  // Back walks the choices the URL kept.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`project=${API_KEY.slug}&range=30d$`));
  await loaded(page, 3);

  // 3. A URL opened as it is: its scope and range are the controls' own.
  await page.goto(`${PAGE}?project=${SUBSCRIPTION.slug}&range=7d`);
  await loaded(page, 1);
  await expect(scope(page)).toHaveAttribute('data-value', SUBSCRIPTION.slug);
  await expect(range(page, '7d')).toBeChecked();

  // 4. The project's own entry: its header, on every section; the run page no longer repeats it (#1423 O8).
  await page.goto(`/p/${API_KEY.slug}`);
  await openProjectAnalytics(page, testInfo);
  await expect(page).toHaveURL(new RegExp(`/analytics\\?project=${API_KEY.slug}`));
  await expect(scope(page)).toHaveAttribute('data-value', API_KEY.slug);
  // #1547 P1-4: a project's own scope opens its own budget; the account-wide scope offers no such button.
  await expect(page.getByTestId('analytics-open-budget')).toHaveAttribute(
    'href',
    `/settings/projects/${API_KEY.slug}/team?focus=budget`,
  );
  await page.goto(`${PAGE}?range=30d`);
  await loaded(page, 5);
  await expect(page.getByTestId('analytics-open-budget')).toHaveCount(0);
  await page.goto(`/p/${API_KEY.slug}/run`);
  await expect(page.getByTestId('run-view')).toBeVisible();
  await expect(page.getByTestId('run-analytics')).toHaveCount(0);
  await openProjectAnalytics(page, testInfo);
  await expect(page).toHaveURL(new RegExp(`/analytics\\?project=${API_KEY.slug}`));
  await expect(scope(page)).toHaveAttribute('data-value', API_KEY.slug);
});

test('the owner splits spend by project, reads every card as tables and sees how each project pays', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(90_000);
  await seedAnalytics(stack, testInfo.workerIndex);

  await page.goto(`${PAGE}?range=30d`);
  await loaded(page, 5);
  // Two ways to pay at once: the subscription's project is named.
  await expect(page.getByTestId('analytics-money-note')).toContainText(SUBSCRIPTION.slug);

  // 1. «По проектам», then a project of it narrows the page to that project.
  const byProject = page.getByTestId('analytics-by-project');
  await byProject.click();
  await expect(byProject).toHaveAttribute('aria-pressed', 'true');
  const projects = page.getByTestId('analytics-spend-projects');
  await expect(projects.getByRole('button')).toHaveCount(3);
  await expectAccessible(page, 'Analytics, spend by project');
  await projects.getByRole('button').filter({ hasText: SUBSCRIPTION.slug }).click();
  await expect(page).toHaveURL(new RegExp(`/analytics\\?project=${SUBSCRIPTION.slug}&range=30d$`));
  await loaded(page, 1);
  await expect(page.getByTestId('analytics-money-note')).toHaveText(ru('analytics.spend.subscription'));

  // 2. «Таблицей» swaps each card's charts for tables, and back.
  await page.goto(`${PAGE}?project=${API_KEY.slug}&range=30d`);
  await loaded(page, 3);
  await expect(page.getByTestId('analytics-money-note')).toHaveCount(0);

  // «Кто вернул»: a summary for a screen reader, and every row a keyboard stop with its tooltip (#1221).
  const quality = card(page, ru('analytics.quality.title'));
  const leader = ru('analytics.srRanked', { name: 'N', value: 'V' }).split('N')[0] ?? '';
  await expect(quality.locator('figcaption .tc-sr-only').filter({ hasText: leader }).first()).toBeAttached();
  const returned = quality
    .getByRole('list', { name: ru('analytics.quality.whoReturned') })
    .locator('.rank__row');
  await returned.first().focus();
  await expect(quality.locator('tc-ranked-bars .tip')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(returned.nth(1)).toBeFocused();
  for (const title of ['delivery', 'quality', 'spend', 'capacity']) {
    const section = card(page, ru(`analytics.${title}.title`));
    const toggle = section.getByRole('button', { name: ru('analytics.asTable') });
    await expect(section.locator('svg[role="group"], ul[aria-label]').first()).toBeVisible();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(section.getByRole('table').first()).toBeVisible();
    await expect(section.locator('svg[role="group"]')).toHaveCount(0);
  }
  await expectAccessible(page, 'Analytics, every card as tables');
  for (const title of ['delivery', 'quality', 'spend', 'capacity']) {
    const section = card(page, ru(`analytics.${title}.title`));
    await section.getByRole('button', { name: ru('analytics.asTable') }).click();
    await expect(section.getByRole('table')).toHaveCount(0);
  }

  // 3. The GitHub-tracker project: delivery explains itself instead of showing zeros; quality still counts.
  await page.goto(`${PAGE}?project=${GITHUB}&range=30d`);
  await loaded(page, 1);
  const delivery = card(page, ru('analytics.delivery.title'));
  await expect(delivery.getByTestId('analytics-delivery-unavailable')).toContainText(
    ru('analytics.delivery.unavailableTitle'),
  );
  // The monitor's tile says the same, not a zero.
  await expect(page.locator('[data-kpi="lead"]')).toContainText(ru('analytics.delivery.unavailableTitle'));
  await expect(card(page, ru('analytics.quality.title')).locator('svg[role="group"]').first()).toBeVisible();
  await expectAccessible(page, 'Analytics, a GitHub-tracker project');
});

test('a bar opens its rows by keyboard and Escape gives focus back to it', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(60_000);
  await seedAnalytics(stack, testInfo.workerIndex);

  const answers = await keepAnalyticsAnswers(page);
  await page.goto(`${PAGE}?project=${API_KEY.slug}&range=7d`);
  await loaded(page, 2);
  const bar = await newestMergeBar(page, answers);
  await bar.focus();
  await page.keyboard.press('Enter');
  const drill = isPhone(testInfo)
    ? page.getByRole('dialog', { name: drillTitle })
    : page.getByTestId('analytics-drill');
  await expect(drill).toBeVisible();
  if (!isPhone(testInfo)) {
    await expect(drill.getByRole('heading', { level: 2 })).toHaveText(drillTitle);
    await expect(drill.getByTestId('analytics-drill-close')).toBeFocused();
  }
  await expect(drill).toContainText(`${API_KEY.prefix}-1`);
  await expectAccessible(page, 'Analytics, drill-down');
  await page.keyboard.press('Escape');
  await expect(drill).toHaveCount(0);
  await expect(bar).toBeFocused();
});

test('a tile, a queue point and a sprint open their rows; the peak reads against the plan (#1228)', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(90_000);
  await seedAnalytics(stack, testInfo.workerIndex);
  const drill = (title: string | RegExp): Locator =>
    isPhone(testInfo) ? page.getByRole('dialog', { name: title }) : page.getByTestId('analytics-drill');
  const closed = async (): Promise<void> => {
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('analytics-drill')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  };

  // Over 30 days the last 6-day bucket holds TC-1 and TC-2 and their jobs; the peak reads «из» the plan's limit.
  await page.goto(`${PAGE}?project=${API_KEY.slug}&range=30d`);
  await loaded(page, 3);
  const peak = ru('analytics.capacity.peakOf', { n: 'N', limit: 'L' })
    .replace('N', '\\d+')
    .replace('L', '\\d+');
  await expect(page.getByRole('heading', { level: 3, name: new RegExp(`^${peak}$`) })).toBeVisible();

  const merged = ru('analytics.drill.title.merged', { when: ru('analytics.drill.whenRange.30d') });
  const tile = page.getByTestId('analytics-kpi-merged');
  await tile.click();
  await expect(drill(merged)).toContainText(`${API_KEY.prefix}-3`);
  await closed();
  if (!isPhone(testInfo)) {
    await expect(tile).toBeFocused();
  }

  const queue = page.getByRole('group', { name: ru('analytics.capacity.queueTitle') }).getByRole('button');
  await queue.last().focus();
  await page.keyboard.press('Enter');
  const jobs = drill(new RegExp(`^${ru('analytics.drill.title.jobs', { when: '' })}`));
  await expect(jobs).toContainText(ru('teamConfig.role.name.qa'));
  await expect(jobs).toContainText(`${API_KEY.prefix}-1`);
  await expectAccessible(page, 'Analytics, jobs drill-down');
  await closed();

  const sprints = page
    .getByRole('group', { name: ru('analytics.delivery.throughputTitle') })
    .getByRole('button');
  await sprints.last().click();
  const sprint = drill(ru('analytics.drill.title.sprint', { n: 1 }));
  await expect(sprint).toContainText(`${API_KEY.prefix}-1`);
  await expect(sprint).toContainText(`${API_KEY.prefix}-2`);
  await expect(sprint).not.toContainText(`${API_KEY.prefix}-3`);
  await closed();
});

test('an outcome and an hour of the load strip open the jobs behind them (#1242)', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(90_000);
  await seedAnalytics(stack, testInfo.workerIndex);
  const drill = (title: RegExp): Locator =>
    isPhone(testInfo) ? page.getByRole('dialog', { name: title }) : page.getByTestId('analytics-drill');
  const closed = async (): Promise<void> => {
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('analytics-drill')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  };
  const answers = await keepAnalyticsAnswers(page);
  await page.goto(`${PAGE}?project=${API_KEY.slug}&range=30d`);
  await loaded(page, 3);

  // Every seeded job finished: «Завершено» lists them, the developer task of TC-1 among them.
  await page.locator('[data-testid="analytics-outcome"][data-outcome="finished"]').click();
  const outcomes = drill(
    new RegExp(`^${ru('analytics.drill.title.outcomes', { outcome: '', when: '' }).split('«')[0]}`),
  );
  await expect(outcomes.getByTestId('analytics-drill-rows')).toContainText(`${API_KEY.prefix}-1`);
  await expectAccessible(page, 'Analytics, outcomes drill-down');
  await closed();

  // The busiest hour of the first strip, found in the answer the page shows (the zone decides which cell it is).
  const dto = JSON.parse(answers.at(-1) ?? '{}') as AnalyticsDto;
  const week = dto.capacity?.runners[0]?.busyMinutes ?? [];
  const busiest = week
    .flatMap((hours, day) => hours.map((minutes, hour) => ({ day, hour, minutes })))
    .reduce((best, cell) => (cell.minutes > best.minutes ? cell : best), { day: 0, hour: 0, minutes: 0 });
  expect(busiest.minutes, 'a busy hour on the strip').toBeGreaterThan(0);
  const cell = page
    .getByTestId('analytics-heats')
    .locator('tc-heat-strip')
    .first()
    .locator(`[data-cell="${String(busiest.day)}-${String(busiest.hour)}"]`);
  await cell.focus();
  await page.keyboard.press('Enter');
  const load = drill(
    new RegExp(
      `^${ru('analytics.drill.title.load', { runner: '', day: '', hour: '', when: '' }).split('«')[0]}`,
    ),
  );
  await expect(load.getByTestId('analytics-drill-rows').locator('li').first()).toBeVisible();
  await expectAccessible(page, 'Analytics, load drill-down');
  await closed();
  if (!isPhone(testInfo)) {
    await expect(cell).toBeFocused();
  }
});

// #1649: in a narrow block a ranked row's name goes above its bar, so no name breaks inside a word («Sicher|heit»,
// «Безопас|ность»), and an outcome («Abgebrochen 0») stays inside its cell.
for (const lang of ['ru', 'de'] as const) {
  test(`ranked names keep their words and the outcomes fit their cells (${lang})`, async ({
    page,
    stack,
  }, testInfo) => {
    test.setTimeout(90_000);
    await seedAnalytics(stack, testInfo.workerIndex);
    if (lang !== 'ru') {
      await page.goto('/settings');
      await switchLanguage(page, lang);
    }
    await page.goto(`${PAGE}?range=30d`);
    await expect(page.getByTestId('analytics-loading')).toHaveCount(0);
    await expect(page.locator('.rank__name').first()).toBeVisible();
    expect(await page.evaluate(wordsBrokenIn, '.rank__name'), 'ranked names').toEqual([]);
    const outside = await page.getByTestId('analytics-outcome').evaluateAll((buttons) =>
      buttons
        .filter((button) => {
          const cell = button.parentElement?.getBoundingClientRect();
          return (
            cell === undefined ||
            button.scrollWidth > button.clientWidth + 1 ||
            button.getBoundingClientRect().right > cell.right + 1
          );
        })
        .map((button) => button.textContent?.replace(/\s+/g, ' ').trim() ?? ''),
    );
    expect(outside, 'outcomes past their cell').toEqual([]);
    // #1649: the queue's end labels («медиана 0,0», «p90 0») overlapped each other and the axis date when the two
    // lines ended close together: they keep apart and inside the plot.
    const queue = page.getByRole('group', { name: copyIn(lang)('analytics.capacity.queueTitle') });
    const clash = await queue.evaluate((svg) => {
      const boxOf = (element: Element) => element.getBoundingClientRect();
      const meet = (a: DOMRect, b: DOMRect) =>
        a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      const ends = Array.from(svg.querySelectorAll('.chart-value'), boxOf);
      const axis = Array.from(svg.querySelectorAll('.chart-axis'), boxOf);
      const floor = Math.max(
        ...Array.from(svg.querySelectorAll('.chart-grid'), (line) => boxOf(line).bottom),
      );
      return [
        ...(ends.length === 2 && meet(ends[0] as DOMRect, ends[1] as DOMRect) ? ['the two end labels'] : []),
        ...ends.flatMap((end, i) =>
          axis.some((label) => meet(end, label)) ? [`end label ${i} and the axis`] : [],
        ),
        ...ends.flatMap((end, i) => (end.bottom > floor + 1 ? [`end label ${i} under the plot`] : [])),
      ];
    });
    expect(clash, 'queue end labels').toEqual([]);
  });
}

test('a member reads the numbers with no money and no runner names, on the page or on the wire', async ({
  page,
  stack,
  context,
}, testInfo) => {
  test.setTimeout(60_000);
  await seedAnalytics(stack, testInfo.workerIndex);
  const member = await seedSessionMember(testInfo.workerIndex, 'teammate');
  await signIn(context, member);

  // Every API answer the page receives, read as it passes: an event listener can lose a body the browser dropped.
  const bodies: { url: string; text: string }[] = [];
  await page.route(
    (url) => url.origin === new URL(stack.baseURL).origin && url.pathname.startsWith('/api/'),
    async (route) => {
      const fetched = await fetchRoute(route);
      bodies.push({ url: route.request().url(), text: fetched.text() });
      await route.fulfill(forwarded(fetched));
    },
  );

  await page.goto(`${PAGE}?range=30d`);
  await loaded(page, 5);
  await expect(page.locator('[data-kpi="spend"]')).toHaveCount(0);
  await expect(page.locator('[data-kpi="firstPass"]')).toHaveCount(1);
  await expect(page.getByTestId('analytics-spend-locked')).toHaveText(ru('analytics.spend.locked'));
  await expect(page.getByTestId('analytics-by-project')).toHaveCount(0);
  await expect(page.getByText(ru('analytics.capacity.runnerN', { n: 1 })).first()).toBeAttached();
  await expectAccessible(page, 'Analytics, member');

  // The member's drill-down carries no cost either: the bar of the newest merge holds TC-1.
  const bar = await newestMergeBar(
    page,
    bodies.filter((body) => isAnalyticsRead(body.url)).map((body) => body.text),
  );
  const rows = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/v1/analytics/items',
  );
  await bar.focus();
  await page.keyboard.press('Enter');
  expect((await rows).status()).toBe(200);
  await expect(page.getByText(`${API_KEY.prefix}-1`).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('analytics-drill')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const text = await page.locator('body').innerText();
  expect(text).not.toContain(RUNNER_NAME);
  expect(text).not.toMatch(/\$|USD/);
  // What a screen reader hears beyond the visible text: the accessible names and descriptions (#1221).
  const spoken = await page.locator('body').evaluate((body) =>
    [...body.querySelectorAll('[aria-label], [aria-description], [title], [alt]')]
      .flatMap((node) =>
        ['aria-label', 'aria-description', 'title', 'alt'].map((name) => node.getAttribute(name)),
      )
      .filter((value) => value !== null)
      .join('\n'),
  );
  expect(spoken).not.toContain(RUNNER_NAME);
  expect(spoken).not.toMatch(/\$|USD/);

  const analytics = bodies.filter((body) => new URL(body.url).pathname.startsWith('/api/v1/analytics'));
  expect(analytics.length).toBeGreaterThanOrEqual(2);
  for (const body of analytics) {
    const dto = JSON.parse(body.text) as Partial<AnalyticsDto & AnalyticsItemsDto>;
    expect(dto.costVisible, body.url).toBe(false);
    if (dto.kpis !== undefined) {
      expect(dto.kpis.spend, body.url).toBeNull();
      expect(dto.cost, body.url).toBeNull();
      expect(
        dto.capacity?.runners.every((runner) => runner.name === null),
        body.url,
      ).toBe(true);
    }
    if (dto.rows !== undefined) {
      expect(
        dto.rows.every((row) => row.cost === null),
        body.url,
      ).toBe(true);
    }
  }
  for (const body of bodies) {
    expect(body.text, body.url).not.toContain(RUNNER_NAME);
  }
});

test('a project with nothing counted yet shows the empty state, with no scope or period to pick (#1423 C5)', async ({
  page,
  stack,
}, testInfo) => {
  await seed(stack, [`geeera/${API_KEY.slug}`]);
  // The page is ink in both themes; the light one is where the primary button lost its contrast (#1221).
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(`${PAGE}?range=30d`);
  await expect(page.getByTestId('analytics-empty')).toBeVisible();
  await expect(page.getByTestId('analytics-empty')).toContainText(ru('analytics.empty.title'));
  await expect(page.getByTestId('analytics-empty')).toContainText(ru('analytics.empty.body'));
  await expect(scope(page)).toHaveCount(0);
  await expect(page.getByTestId('analytics-range')).toHaveCount(0);
  const cta = page.getByTestId('analytics-empty').getByRole('link', { name: ru('analytics.empty.cta') });
  const [ink, fill] = await cta.evaluate((link) => {
    const style = getComputedStyle(link);
    return [style.color, style.backgroundColor];
  });
  expect(contrast(ink, fill), `${ink} on ${fill}`).toBeGreaterThanOrEqual(4.5);
  if (isPhone(testInfo)) {
    // #1527: under the sidebar's width the h1 is sr-only too, so the header draws nothing here; its top gap must
    // not survive that — the empty state sits right under the page's own top padding, not a blank band below it.
    const host = page.locator('tc-analytics-page');
    const hostBox = await host.boundingBox();
    const paddingTop = await host.evaluate((element) =>
      Number.parseFloat(getComputedStyle(element).paddingTop),
    );
    const empty = await page.getByTestId('analytics-empty').boundingBox();
    if (hostBox === null || empty === null) throw new Error('the page or the empty state has no box');
    expect(
      empty.y - (hostBox.y + paddingTop),
      'no gap above the empty state beyond the page padding',
    ).toBeLessThan(2);
  }
  await expectAccessible(page, 'Analytics, empty');
});

test('under 900 px the top bar names the page: the h1 is kept for screen readers, the period line heads the row (#1523)', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(60_000);
  await seedAnalytics(stack, testInfo.workerIndex);
  const widths = isPhone(testInfo) ? [390] : [768, 1440];
  for (const width of widths) {
    if (!isPhone(testInfo)) await page.setViewportSize({ width, height: 900 });
    await page.goto(`${PAGE}?range=30d`);
    await loaded(page, 5);
    const heading = page.getByRole('heading', { level: 1, name: ru('analytics.title') });
    // Still the page's one h1 for assistive tech, at every width.
    await expect(heading).toHaveCount(1);
    const meta = page.locator('.page__meta');
    const controls = page.getByTestId('analytics-controls');
    await expect(meta).toBeVisible();
    await expect(controls).toBeVisible();
    if (width < 900) {
      await expect(heading).toHaveClass(/\btc-sr-only\b/u);
      await expect(page.getByTestId('shell-switch-name')).toHaveText(ru('shell.analytics'));
      const head = await page.locator('.page__head').boundingBox();
      const line = await meta.boundingBox();
      const row = await controls.boundingBox();
      if (head === null || line === null || row === null) throw new Error('the header has no box');
      if (width < 520) {
        // A column on the phone: the period line is its first line, nothing of the hidden title above it.
        expect(line.y - head.y, `${String(width)}: the period line on top`).toBeLessThan(1);
      } else {
        // One row: no taller than the controls, the period line level with them, nothing of the title above.
        expect(head.height - row.height, `${String(width)}: the row is the controls' height`).toBeLessThan(1);
        const middle = line.y + line.height / 2;
        expect(middle, `${String(width)}: the period line beside the controls`).toBeGreaterThan(row.y);
        expect(middle, `${String(width)}: the period line beside the controls`).toBeLessThan(
          row.y + row.height,
        );
        expect(
          line.x + line.width,
          `${String(width)}: the period line before the controls`,
        ).toBeLessThanOrEqual(row.x);
      }
    } else {
      await expect(heading).toBeVisible();
      await expect(heading).not.toHaveClass(/\btc-sr-only\b/u);
    }
    // Nothing in the header reaches past the page sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await expectAccessible(page, `Analytics at ${String(width)}`);
  }
});

test('the monitor keeps the tablet-width padding at a tablet width (#1548 rework)', async ({
  page,
  stack,
}, testInfo) => {
  test.skip(isPhone(testInfo), 'the phone is already under the tablet breakpoint');
  await seedAnalytics(stack, testInfo.workerIndex);
  await page.setViewportSize({ width: 700, height: 900 });
  await page.goto(`${PAGE}?range=30d`);
  await loaded(page, 5);
  // `tc-monitor`'s own frame rule is unconditional and more specific than a plain `.mon`, so the tablet/phone
  // override must match it in specificity too, or the desktop padding wins here instead (#1548 rework).
  await expect(page.locator('.mon')).toHaveCSS('padding', '16px');
});
