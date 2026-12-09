import type { Page } from '@playwright/test';
import { OWNER_ACCOUNT_ID, type AnalyticsDto } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { startOnPaperDesk, turnOnPult } from './support/skin';
import { seed } from './support/stack';
import { localD1, sqlText } from './support/tracker-seed';

/**
 * The «Пульт» hero's «влито сегодня · за 30 дней» on All projects (#1257), on the real local stack, desktop and
 * iPhone. Merged PRs are seeded in D1 as the mirror holds them; the hero shows what the two `/analytics` reads it
 * made say, and the 30-day figure is the «Влито» tile of `/analytics` itself. Paper Desk has no hero and reads none.
 */

const SLUG = 'team-console';
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** Merged within the last 30 days: two a minute ago (today), two ten days ago. One 40 days ago counts in neither. */
const MERGED_IN_MONTH = 4;
const MERGED_TODAY = 2;

const iso = (msAgo: number): string => new Date(Date.now() - msAgo).toISOString();

function pullSql(number: number, mergedAgo: number): string {
  const cells = [
    sqlText(SLUG),
    sqlText(String(number)),
    String(number),
    sqlText(`Merged ${String(number)}`),
    sqlText(`feature/${String(number)}`),
    sqlText('a'.repeat(40)),
    sqlText('dev'),
    sqlText('merged'),
    sqlText(`https://github.com/geeera/${SLUG}/pull/${String(number)}`),
    sqlText('success'),
    '0',
    '0',
    sqlText(iso(mergedAgo)),
    sqlText(iso(mergedAgo)),
    sqlText(iso(mergedAgo + DAY_MS)),
    sqlText(iso(mergedAgo)),
  ];
  return `INSERT INTO pull_requests (project_slug, external_id, number, title, head_ref, head_sha, base_ref, state, url,
       ci_state, ci_stale, head_fork, updated_at, synced_at, opened_at, merged_at) VALUES (${cells.join(', ')});`;
}

/** The `/analytics` answers of the page by range, kept as they pass (#1221: never read a body after render). */
async function keepAnalyticsAnswers(page: Page): Promise<Map<string, AnalyticsDto>> {
  const answers = new Map<string, AnalyticsDto>();
  await page.route(
    (url) => url.pathname === '/api/v1/analytics',
    async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as AnalyticsDto;
      answers.set(new URL(route.request().url()).searchParams.get('range') ?? '', body);
      await route.fulfill({ response, json: body });
    },
  );
  return answers;
}

/** One finished job: with none, the account has no history and `/analytics` shows its empty state (#783). */
const jobSql = `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, created_at)
  VALUES (${[
    '01E2E1257JB000000000000001',
    OWNER_ACCOUNT_ID,
    SLUG,
    'orchestrate',
    'orchestrator',
    'owner',
    'finished',
    iso(20 * DAY_MS),
  ]
    .map(sqlText)
    .join(', ')});`;

test.beforeEach(async ({ stack }, testInfo) => {
  requireLocalStack(stack);
  await seed(stack, [`geeera/${SLUG}`]);
  await localD1(
    testInfo.workerIndex,
    [
      jobSql,
      pullSql(501, MINUTE_MS),
      pullSql(502, MINUTE_MS),
      pullSql(503, 10 * DAY_MS),
      pullSql(504, 10 * DAY_MS),
      pullSql(505, 40 * DAY_MS),
    ].join('\n'),
  );
});

test('«Пульт»: the hero shows merged today and in 30 days, as /analytics counts them', async ({
  page,
}, testInfo) => {
  const answers = await keepAnalyticsAnswers(page);
  await page.goto('/overview');
  await turnOnPult(page);
  const hero = page.getByTestId('overview-hero');
  await expect(hero).toBeVisible();
  const figure = (id: string) => hero.getByTestId(id).locator('dd');
  await expect(hero.getByTestId('hero-merged-today').locator('dt')).toHaveText(
    ru('overview.hero.mergedToday'),
  );
  await expect(hero.getByTestId('hero-merged-month').locator('dt')).toHaveText(
    ru('overview.hero.mergedMonth'),
  );
  await expect(figure('hero-merged-month')).toHaveText(String(MERGED_IN_MONTH));

  // The same numbers as the reads the page made: every project the owner sees, in the device's zone.
  const week = answers.get('7d');
  const month = answers.get('30d');
  expect(week?.scope.project).toBeNull();
  expect(month?.kpis.merged.value).toBe(MERGED_IN_MONTH);
  expect(week?.kpis.merged.spark.at(-1)).toBe(MERGED_TODAY);
  await expect(figure('hero-merged-today')).toHaveText(String(week?.kpis.merged.spark.at(-1)));
  expect(answers.size).toBe(2);

  // Each figure is one line inside the hero on the phone too, with four figures sharing its width.
  for (const id of ['hero-running', 'hero-waiting', 'hero-merged-today', 'hero-merged-month']) {
    const fit = await figure(id).evaluate((dd) => {
      const box = dd.getBoundingClientRect();
      const heroBox = dd.closest('[data-testid="overview-hero"]')?.getBoundingClientRect();
      return {
        height: box.height,
        lineHeight: parseFloat(getComputedStyle(dd).lineHeight),
        inside: heroBox !== undefined && box.right <= heroBox.right && box.left >= heroBox.left,
      };
    });
    expect(fit.height, id).toBeLessThan(fit.lineHeight * 1.5);
    expect(fit.inside, id).toBe(true);
  }
  await hero.screenshot({ path: testInfo.outputPath(`hero-${testInfo.project.name}.png`) });
  await expectAccessible(page, 'All projects hero with merged figures');

  // `/analytics` over 30 days says the same in its «Влито» tile.
  await page.goto('/analytics?range=30d');
  await expect(page.getByTestId('analytics-loading')).toHaveCount(0);
  await expect(page.locator('[data-kpi="merged"] .mon__value')).toHaveText(String(MERGED_IN_MONTH));
});

test('Paper Desk: no hero, and no analytics read for it', async ({ page }) => {
  await startOnPaperDesk(page);
  const reads: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/v1/analytics') {
      reads.push(request.url());
    }
  });
  await page.goto('/overview');
  await expect(page.locator(`[data-card-slug="${SLUG}"]`)).toBeVisible();
  await expect(page.getByTestId('overview-hero')).toBeHidden();
  expect(reads).toEqual([]);
});
