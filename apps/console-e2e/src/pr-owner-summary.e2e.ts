import type { Page, Route } from '@playwright/test';
import type { GateDto } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { clearFakePulls, fakePost, seed, type Stack } from './support/stack';
import { localD1, sqlText } from './support/tracker-seed';

/**
 * «Что изменится для вас» on the PR page (#1556 slice 2) on the local stack, for a project still on GitHub Issues.
 * The page and the Worker are real, and the Worker reads the pull request's body by repository id from the fake
 * GitHub, which serves the PR seeded here. Only the gate's answer is replaced (the fake serves no reviews or checks),
 * so the readiness card beside the block has something to say.
 */

const SLUG = 'team-console';
const REPO = 'geeera/team-console';
const PR = 7;
const HEAD = 'c'.repeat(40);
const SUMMARY = 'Доска открывается быстрее: раньше она загружала задачи дважды, и список на секунду мигал.';
const HOSTILE = [
  '<script>window.pwned = true</script>',
  '[нажмите](javascript:alert(1))',
  '![i](https://evil.test/pixel.png)',
  'https://evil.test/phish',
];

const READY: GateDto = {
  passed: true,
  required: ['QA', 'REVIEW'],
  verdicts: {
    QA: { verdict: 'APPROVED', current: true, at: '2026-12-25T10:00:00.000Z' },
    REVIEW: { verdict: 'APPROVED', current: true, at: '2026-12-25T10:00:00.000Z' },
  },
  missing: [],
  why: {
    QA: { required: true, why: 'review.qa is always' },
    REVIEW: { required: true, why: 'code paths changed' },
    SECURITY: { required: false, why: 'no security path changed' },
  },
  policy: { configured: true, qa: 'always', reviewer: 'code', code_paths: ['apps/**'], max_rework_rounds: 1 },
  ci: { state: 'pass' },
  base: 'dev',
  head_sha: HEAD,
  security_reasons: [],
  source: 'github',
  gate_source: 'github',
  mergeable: 'clean',
  draft: false,
  judged_at: '2026-12-25T12:05:00.000Z',
  base_sha: 'd'.repeat(40),
  missing_codes: [],
  security_codes: [],
  merge_blockers: ['off'],
};

/** The pull request as GitHub's JSON, with `body`. */
function pullJson(body: string | null): Record<string, unknown> {
  return {
    id: 1_556_007,
    number: PR,
    title: 'Доска открывается без двойной загрузки',
    body,
    state: 'open',
    draft: false,
    head: { ref: 'feature/12-board', sha: HEAD, repo: { id: 1, full_name: REPO } },
    base: { ref: 'dev' },
    user: { login: 'team-console-team' },
    labels: [],
    mergeable: true,
    merged_at: null,
    created_at: '2026-12-25T09:00:00Z',
    updated_at: '2026-12-25T12:00:00Z',
    html_url: `https://github.com/${REPO}/pull/${String(PR)}`,
  };
}

/** The project with PR #7 in the console's mirror and, on the fake GitHub, with `body`. */
async function prepared(stack: Stack, workerIndex: number, body: string | null): Promise<void> {
  await seed(stack, [REPO]);
  const at = new Date().toISOString();
  await localD1(
    workerIndex,
    `INSERT INTO pull_requests (project_slug, external_id, number, title, head_ref, head_sha, base_ref, state, url,
       ci_state, ci_stale, head_fork, updated_at, synced_at)
     VALUES (${[SLUG, String(PR)].map(sqlText).join(', ')}, ${String(PR)},
       ${['Доска открывается без двойной загрузки', 'feature/12-board', HEAD, 'dev', 'open', `https://github.com/${REPO}/pull/${String(PR)}`].map(sqlText).join(', ')},
       'success', 0, 0, ${sqlText(at)}, ${sqlText(at)});`,
  );
  await fakePost(stack, '/_fake/pulls', { repo: REPO, pulls: [pullJson(body)] });
}

async function answerGate(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname === `/api/v1/projects/${SLUG}/prs/${String(PR)}/gate`,
    async (route: Route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(READY) });
    },
  );
}

const block = (page: Page) => page.getByTestId('owner-summary');
const readinessStatus = (page: Page) => page.getByTestId('readiness-status');

async function openPr(page: Page): Promise<void> {
  await page.goto(`/p/${SLUG}/prs/${String(PR)}`);
  await expect(readinessStatus(page)).toHaveText(ru('gate.readiness.ready.status'));
  await expect(block(page)).not.toHaveAttribute('aria-busy', 'true');
}

/** axe in both «Пульт» schemes, and no horizontal scroll in either. */
async function expectAccessibleBothThemes(page: Page, screen: string): Promise<void> {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);
    await expectAccessible(page, `${screen}, ${colorScheme}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
}

test.beforeEach(({ stack }) => {
  requireLocalStack(stack);
});

test.afterEach(async ({ stack }) => {
  // Later specs on this worker expect the mock's pull requests.
  await clearFakePulls(stack, REPO);
});

test('the author’s words for the owner, read live from GitHub, show as plain text under their label, after the card', async ({
  page,
  stack,
}, testInfo) => {
  const body = [
    '## Summary',
    'Internal notes.',
    '',
    '## For the owner',
    SUMMARY,
    '',
    ...HOSTILE,
    '',
    '## Test plan',
    '- e2e',
  ].join('\n');
  await prepared(stack, testInfo.workerIndex, body);
  await answerGate(page);
  await openPr(page);

  await expect(block(page).getByRole('heading', { level: 2, name: ru('gate.summary.title') })).toBeVisible();
  await expect(block(page).getByText(ru('gate.summary.source'))).toBeVisible();
  const text = block(page).getByTestId('owner-summary-text');
  await expect(text).toHaveAttribute('dir', 'auto');
  expect(await text.evaluate((element) => element.textContent)).toBe([SUMMARY, '', ...HOSTILE].join('\n'));
  // Markup and URLs are characters: no element, no link, no image, no script ran.
  await expect(block(page).locator('a, img, script')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as Record<string, unknown>)['pwned'])).toBeUndefined();
  await expect(page.getByText('Internal notes.')).toHaveCount(0);
  await expect(page.getByText('- e2e')).toHaveCount(0);

  // The card is read first on both layouts; the block stays out of it.
  const order = await page.evaluate(() => {
    const card = document.querySelector('[data-testid="readiness-card"]');
    const summary = document.querySelector('[data-testid="owner-summary"]');
    return (
      card !== null &&
      summary !== null &&
      Boolean(card.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING)
    );
  });
  expect(order).toBe(true);
  await expect(page.getByTestId('readiness-card').getByTestId('owner-summary')).toHaveCount(0);
  await expectAccessibleBothThemes(page, 'PR page, author’s summary');
});

test('a body without the section says the author did not describe it', async ({ page, stack }, testInfo) => {
  await prepared(stack, testInfo.workerIndex, '## Summary\nOnly for developers.');
  await answerGate(page);
  await openPr(page);
  await expect(block(page).getByTestId('owner-summary-missing')).toHaveText(ru('gate.summary.missing'));
  await expect(block(page).getByText(ru('gate.summary.source'))).toHaveCount(0);
  await expectAccessibleBothThemes(page, 'PR page, no summary');
});

test('a text over 1,000 characters is cut and says so', async ({ page, stack }, testInfo) => {
  await prepared(stack, testInfo.workerIndex, `## For the owner\n${'Длинный текст. '.repeat(400)}`);
  await answerGate(page);
  await openPr(page);
  const shown = (await block(page).getByTestId('owner-summary-text').textContent()) ?? '';
  expect(Array.from(shown)).toHaveLength(1000);
  expect(shown.endsWith('…')).toBe(true);
  await expect(block(page).getByTestId('owner-summary-cut')).toHaveText(ru('gate.summary.cut'));
});

test('a failed read is its own state, leaves the card as it was, and «Повторить» reads it again', async ({
  page,
  stack,
}, testInfo) => {
  await prepared(stack, testInfo.workerIndex, `## For the owner\n${SUMMARY}`);
  await answerGate(page);
  const summaryPath = `/api/v1/projects/${SLUG}/prs/${String(PR)}/summary`;
  await page.route(
    (url) => url.pathname === summaryPath,
    async (route: Route) => {
      await route.fulfill({
        status: 502,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          type: 'https://team-console.dev/problems/github-unavailable',
          title: 'Bad gateway',
          status: 502,
        }),
      });
    },
  );
  await openPr(page);
  await expect(block(page).getByTestId('owner-summary-failed')).toHaveText(ru('gate.summary.failed'));
  await expect(block(page).getByTestId('owner-summary-missing')).toHaveCount(0);
  await expect(readinessStatus(page)).toHaveText(ru('gate.readiness.ready.status'));
  await expectAccessibleBothThemes(page, 'PR page, summary failed');

  await page.unroute((url) => url.pathname === summaryPath);
  await block(page).getByTestId('owner-summary-retry').click();
  await expect(block(page).getByTestId('owner-summary-text')).toHaveText(SUMMARY);
  await expect(readinessStatus(page)).toHaveText(ru('gate.readiness.ready.status'));
});

test('an API without the summary read leaves the block out and the page whole', async ({
  page,
  stack,
}, testInfo) => {
  await prepared(stack, testInfo.workerIndex, `## For the owner\n${SUMMARY}`);
  await answerGate(page);
  await page.route(
    (url) => url.pathname === `/api/v1/projects/${SLUG}/prs/${String(PR)}/summary`,
    async (route: Route) => {
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"not found"}' });
    },
  );
  await page.goto(`/p/${SLUG}/prs/${String(PR)}`);
  await expect(readinessStatus(page)).toHaveText(ru('gate.readiness.ready.status'));
  await expect(page.getByTestId('pr-dev-details')).toBeVisible();
  await expect(block(page)).toHaveCount(0);
});
