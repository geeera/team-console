import type { Page } from '@playwright/test';
import { OWNER_ACCOUNT_ID, type AnalyticsDto, type OverviewDto } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { startOnPaperDesk, turnOnPult } from './support/skin';
import { seed } from './support/stack';
import { localD1, sqlText } from './support/tracker-seed';
import { fetchRoute } from './support/route-body';

/**
 * The «Пульт» hero's «влито сегодня · за 30 дней» on All projects (#1257), on the real local stack, desktop and
 * iPhone. Merged PRs are seeded in D1 as the mirror holds them; the figures come with the one overview read (#1299)
 * and say what `/analytics` says for the same zone: the last 7d bucket and the 30d «Влито». No skin reads analytics.
 */

const SLUG = 'team-console';
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/**
 * Merged within the last 30 days: two a minute ago, two ten days ago. One 40 days ago counts in neither. The month is
 * 4 at any hour; "a minute ago" is yesterday in the first minute after local midnight, so today's figure is checked
 * against the instants seeded and the day `/analytics` names, never assumed to be 2 (#1299).
 */
const MERGED_IN_MONTH = 4;
const MERGED_AGO = [MINUTE_MS, MINUTE_MS, 10 * DAY_MS, 10 * DAY_MS, 40 * DAY_MS] as const;

let seededAt = 0;
const iso = (msAgo: number): string => new Date(seededAt - msAgo).toISOString();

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

/** The overview answers of the page, kept as they pass (#1221: never read a body after render). */
async function keepOverviewAnswers(page: Page): Promise<{ url: URL; body: OverviewDto }[]> {
  const answers: { url: URL; body: OverviewDto }[] = [];
  await page.route(
    (url) => url.pathname === '/api/v1/overview',
    async (route) => {
      const fetched = await fetchRoute(route);
      const body = fetched.json() as OverviewDto;
      answers.push({ url: new URL(route.request().url()), body });
      await route.fulfill({ response: fetched.response, json: body });
    },
  );
  return answers;
}

/** One finished job: with none, the account has no history and `/analytics` shows its empty state (#783). */
const jobSql =
  (): string => `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, created_at)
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
  seededAt = Date.now();
  await seed(stack, [`geeera/${SLUG}`]);
  await localD1(
    testInfo.workerIndex,
    [jobSql(), ...MERGED_AGO.map((ago, index) => pullSql(501 + index, ago))].join('\n'),
  );
});

/** How many seeded PRs fall inside a bucket `/analytics` names. */
function seededIn(bucket: { readonly from: string; readonly to: string } | undefined): number {
  if (bucket === undefined) {
    return -1;
  }
  const [from, to] = [Date.parse(bucket.from), Date.parse(bucket.to)];
  return MERGED_AGO.filter((ago) => seededAt - ago >= from && seededAt - ago < to).length;
}

test('«Пульт»: the hero shows merged today and in 30 days from the overview read, as /analytics counts them', async ({
  page,
}, testInfo) => {
  const analyticsReads: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/v1/analytics') {
      analyticsReads.push(request.url());
    }
  });
  const answers = await keepOverviewAnswers(page);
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

  // One read for the page, in the device's zone; the hero makes none of its own.
  // The browser's own name for the configured zone (Chromium says Europe/Kiev).
  const zone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const shown = answers.at(-1);
  expect(shown?.url.searchParams.get('tz')).toBe(zone);
  expect(shown?.body.merged?.month).toBe(MERGED_IN_MONTH);
  await expect(figure('hero-merged-today')).toHaveText(String(shown?.body.merged?.today));
  expect(analyticsReads).toEqual([]);

  // The same numbers `/analytics` gives for every project the owner sees in that zone. Two reads a moment apart can
  // straddle midnight, so the pair is read again until both name the same day.
  await expect(async () => {
    const tz = `tz=${encodeURIComponent(zone)}`;
    const overview = (await (await page.request.get(`/api/v1/overview?${tz}`)).json()) as OverviewDto;
    const week = (await (await page.request.get(`/api/v1/analytics?range=7d&${tz}`)).json()) as AnalyticsDto;
    const month = (await (
      await page.request.get(`/api/v1/analytics?range=30d&${tz}`)
    ).json()) as AnalyticsDto;
    expect(week.scope.project).toBeNull();
    expect(overview.merged).toEqual({
      today: week.kpis.merged.spark.at(-1),
      month: month.kpis.merged.value,
    });
    expect(overview.merged?.today).toBe(seededIn(week.buckets.at(-1)));
  }).toPass({ timeout: 15_000 });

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

test('Paper Desk: no hero, and no analytics read', async ({ page }) => {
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
