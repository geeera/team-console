import type { Page, Route } from '@playwright/test';
import type { GateDto } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { seed, type Stack } from './support/stack';
import { localD1, sqlText } from './support/tracker-seed';

/**
 * The PR page's readiness card (#1556 slice 1) on the local stack, for a project still on GitHub Issues: the page, the
 * PR mirror and the Worker are real; the gate's answer is replaced per test with what the GitHub-tracker judgement
 * answers (`GateDto`, the shapes of `libs/worker/gate/fixtures/pr-gate-github.json`), since the fake GitHub serves no
 * reviews, check runs or link records. Where no answer is replaced, the real Worker answers (the fake has no such PR:
 * «Не удалось проверить»).
 */

const SLUG = 'team-console';
const REPO = 'geeera/team-console';
const PR = 7;
const HEAD = 'c'.repeat(40);
const APPROVED = { verdict: 'APPROVED', current: true, at: '2026-12-25T10:00:00.000Z' } as const;
const JUDGED_AT = '2026-12-25T12:05:00.000Z';

function gate(over: Partial<GateDto> = {}): GateDto {
  return {
    passed: true,
    required: ['QA', 'REVIEW'],
    verdicts: { QA: APPROVED, REVIEW: APPROVED },
    missing: [],
    why: {
      QA: { required: true, why: 'review.qa is always' },
      REVIEW: { required: true, why: 'code paths changed' },
      SECURITY: { required: false, why: 'no security path changed' },
    },
    policy: {
      configured: true,
      qa: 'always',
      reviewer: 'code',
      code_paths: ['apps/**'],
      max_rework_rounds: 1,
    },
    ci: { state: 'pass' },
    base: 'dev',
    head_sha: HEAD,
    security_reasons: [],
    source: 'github',
    gate_source: 'github',
    mergeable: 'clean',
    draft: false,
    judged_at: JUDGED_AT,
    base_sha: 'd'.repeat(40),
    missing_codes: [],
    security_codes: [],
    merge_blockers: ['off'],
    ...over,
  };
}

const NOT_READY = gate({
  passed: false,
  verdicts: { QA: APPROVED },
  missing: [
    'REVIEW: no verdict on this head',
    'CI failed on this head',
    'something the console has not heard of',
  ],
  missing_codes: ['review-none', 'ci-fail', 'review-bot-quorum' as 'review-none'],
  ci: { state: 'fail' },
});

const CI_RUNNING = gate({
  passed: false,
  missing: ['CI pending'],
  missing_codes: ['ci-pending'],
  ci: { state: 'pending' },
});

/** The project on GitHub Issues with PR #7 in the console's mirror. */
async function prepared(
  stack: Stack,
  workerIndex: number,
  state: 'open' | 'merged' | 'closed' = 'open',
): Promise<void> {
  await seed(stack, [REPO]);
  const at = new Date().toISOString();
  await localD1(
    workerIndex,
    `INSERT INTO pull_requests (project_slug, external_id, number, title, head_ref, head_sha, base_ref, state, url,
       ci_state, ci_stale, head_fork, updated_at, synced_at)
     VALUES (${[SLUG, String(PR)].map(sqlText).join(', ')}, ${String(PR)},
       ${['Доска открывается без двойной загрузки', 'feature/12-board', HEAD, 'dev', state, `https://github.com/${REPO}/pull/${String(PR)}`].map(sqlText).join(', ')},
       'success', 0, 0, ${sqlText(at)}, ${sqlText(at)});`,
  );
}

/** Answers the gate read with `answers` in turn (the last one again after), recording each request's URL. */
async function answerGate(page: Page, answers: readonly unknown[]): Promise<string[]> {
  const urls: string[] = [];
  await page.route(
    (url) => url.pathname === `/api/v1/projects/${SLUG}/prs/${String(PR)}/gate`,
    async (route: Route) => {
      urls.push(route.request().url());
      const body = answers[Math.min(urls.length - 1, answers.length - 1)];
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    },
  );
  return urls;
}

const card = (page: Page) => page.getByTestId('readiness-card');
const status = (page: Page) => card(page).getByTestId('readiness-status');

async function openPr(page: Page): Promise<void> {
  await page.goto(`/p/${SLUG}/prs/${String(PR)}`);
  await expect(status(page)).toBeVisible();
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

test('a ready PR says so in the owner’s words, with its checks and when it was judged, and no merge button', async ({
  page,
  stack,
}, testInfo) => {
  await prepared(stack, testInfo.workerIndex);
  await answerGate(page, [gate()]);
  await openPr(page);

  await expect(card(page).getByRole('heading', { level: 2, name: ru('gate.readiness.title') })).toBeVisible();
  await expect(status(page)).toHaveText(ru('gate.readiness.ready.status'));
  await expect(card(page).getByTestId('readiness-body')).toHaveText(ru('gate.readiness.ready.body'));
  await expect(card(page).getByTestId('readiness-chip')).toHaveText(ru('gate.readiness.chip.ready'));
  const checks = card(page).getByTestId('readiness-checks');
  await expect(checks.locator('[data-check="REVIEW"]')).toContainText(
    ru('gate.readiness.checks.status.passed'),
  );
  await expect(checks.locator('[data-check="SECURITY"]')).toContainText(
    ru('gate.readiness.checks.status.not-needed'),
  );
  await expect(checks.locator('[data-check="CI"]')).toContainText(ru('gate.readiness.checks.status.passed'));
  await expect(page.getByTestId('pr-judged-at')).toContainText(/\d\d:\d\d/);
  await expect(page.getByRole('button', { name: /Слить/ })).toHaveCount(0);
  // The announcement waits for a change: the first answer is read from the card itself.
  await expect(card(page).getByTestId('readiness-announcement')).toHaveText('');

  // The gate's own card and the verdicts sit behind the developer details, closed until asked.
  const details = page.getByTestId('pr-dev-details');
  await expect(details.getByTestId('gate-card')).toBeHidden();
  await details.locator('summary').click();
  await expect(details.getByTestId('gate-card')).toBeVisible();
  await expect(details.getByTestId('pr-head-line')).toContainText(HEAD.slice(0, 7));
  await expectAccessibleBothThemes(page, 'PR page, ready');
});

test('a PR that is not ready lists what is missing, an unknown code as the general sentence, never the gate’s text', async ({
  page,
  stack,
}, testInfo) => {
  await prepared(stack, testInfo.workerIndex);
  await answerGate(page, [NOT_READY]);
  await openPr(page);

  await expect(status(page)).toHaveText(ru('gate.readiness.not-ready.status'));
  await expect(card(page).getByTestId('readiness-reasons').locator('li')).toHaveText([
    ru('gate.readiness.reason.review-none'),
    ru('gate.readiness.reason.ci-fail'),
    ru('gate.readiness.reason.other'),
  ]);
  for (const reason of NOT_READY.missing) {
    await expect(page.getByText(reason)).toBeHidden();
  }
  await expect(card(page).getByTestId('readiness-chip')).toHaveText(ru('gate.readiness.chip.not-ready'));
  await expectAccessibleBothThemes(page, 'PR page, not ready');

  // Raw reasons only inside the developer details.
  await page.getByTestId('pr-dev-details').locator('summary').click();
  await expect(page.getByTestId('gate-missing')).toContainText(NOT_READY.missing[2] ?? '');
});

test('«Обновить» reads past the cache, moves focus to the title and announces the change once', async ({
  page,
  stack,
}, testInfo) => {
  await prepared(stack, testInfo.workerIndex);
  const urls = await answerGate(page, [NOT_READY, gate()]);
  await openPr(page);
  await expect(status(page)).toHaveText(ru('gate.readiness.not-ready.status'));
  expect(urls.every((url) => !url.includes('fresh='))).toBe(true);

  const prRead = page.waitForRequest((request) => request.url().includes(`/prs/${String(PR)}?fresh=1`));
  await page.getByTestId('pr-refresh').click();
  await prRead;
  await expect(status(page)).toHaveText(ru('gate.readiness.ready.status'));
  expect(urls.at(-1)).toContain('fresh=1');
  await expect(page.getByTestId('pr-title')).toBeFocused();
  await expect(card(page).getByTestId('readiness-announcement')).toHaveText(
    ru('gate.readiness.ready.status'),
  );
});

test('a gate the Worker cannot answer is «Не удалось проверить» with «Повторить», never ready', async ({
  page,
  stack,
}, testInfo) => {
  await prepared(stack, testInfo.workerIndex);
  // The real Worker: the fake GitHub holds no PR #7, so the judgement answers 404.
  await openPr(page);
  await expect(status(page)).toHaveText(ru('gate.readiness.unchecked.status'));
  await expect(card(page).getByTestId('readiness-chip')).toHaveText(ru('gate.readiness.chip.unchecked'));
  await expect(card(page).getByTestId('readiness-checks')).toHaveCount(0);
  await expectAccessibleBothThemes(page, 'PR page, could not check');

  const urls = await answerGate(page, [gate()]);
  await card(page).getByTestId('readiness-retry').click();
  await expect(status(page)).toHaveText(ru('gate.readiness.ready.status'));
  expect(urls).toHaveLength(1);
  expect(urls[0]).toContain('fresh=1');
});

test('an older or malformed answer that says passed is read as a failure, not as ready', async ({
  page,
  stack,
}, testInfo) => {
  await prepared(stack, testInfo.workerIndex);
  const { mergeable: _mergeable, missing_codes: _codes, judged_at: _at, ...older } = gate();
  await answerGate(page, [older]);
  await openPr(page);
  await expect(status(page)).toHaveText(ru('gate.readiness.unchecked.status'));
  await expect(page.getByText(ru('gate.readiness.ready.status'))).toHaveCount(0);
});

test('while CI runs the card says so and re-reads by itself a minute later', async ({
  page,
  stack,
}, testInfo) => {
  await prepared(stack, testInfo.workerIndex);
  await page.clock.install();
  const urls = await answerGate(page, [CI_RUNNING, gate()]);
  await openPr(page);
  await expect(status(page)).toHaveText(ru('gate.readiness.ci-running.status'));
  await expect(card(page).getByTestId('readiness-body')).toHaveText(ru('gate.readiness.ci-running.body'));
  await expect(card(page).locator('tc-live-dot')).toHaveAttribute('aria-hidden', 'true');
  await expectAccessibleBothThemes(page, 'PR page, CI running');

  await page.clock.fastForward(61_000);
  await expect(status(page)).toHaveText(ru('gate.readiness.ready.status'));
  expect(urls).toHaveLength(2);
  expect(urls[1]).not.toContain('fresh=');
  await expect(card(page).getByTestId('readiness-announcement')).toHaveText(
    ru('gate.readiness.ready.status'),
  );
});

const STATES = [
  {
    name: 'a draft',
    answer: gate({ passed: false, draft: true, missing: ['draft'], missing_codes: ['pr-draft'] }),
    kind: 'draft',
  },
  {
    name: 'a conflict',
    answer: gate({
      passed: false,
      mergeable: 'conflict',
      missing: ['conflict'],
      missing_codes: ['pr-conflict'],
    }),
    kind: 'conflict',
  },
  {
    name: 'a fork',
    answer: gate({ passed: false, missing: ['fork'], missing_codes: ['fork-head'] }),
    kind: 'fork',
  },
] as const;

for (const { name, answer, kind } of STATES) {
  test(`${name} is a state of its own`, async ({ page, stack }, testInfo) => {
    await prepared(stack, testInfo.workerIndex);
    await answerGate(page, [answer]);
    await openPr(page);
    await expect(status(page)).toHaveText(ru(`gate.readiness.${kind}.status`, { base: 'dev' }));
    await expect(card(page).getByTestId('readiness-body')).toHaveText(ru(`gate.readiness.${kind}.body`));
    await expectAccessible(page, `PR page, ${kind}`);
  });
}

test('a merged PR says so, with no refresh and no checks', async ({ page, stack }, testInfo) => {
  await prepared(stack, testInfo.workerIndex, 'merged');
  await answerGate(page, [gate({ passed: false, missing: ['merged'], missing_codes: ['pr-merged'] })]);
  await openPr(page);
  await expect(status(page)).toHaveText(ru('gate.readiness.merged.status'));
  await expect(page.getByTestId('pr-refresh')).toHaveCount(0);
  await expect(card(page).getByTestId('readiness-checks')).toHaveCount(0);
  await expectAccessible(page, 'PR page, merged');
});

test('a closed PR says it was closed without merging', async ({ page, stack }, testInfo) => {
  await prepared(stack, testInfo.workerIndex, 'closed');
  await answerGate(page, [gate({ passed: false, missing: ['closed'], missing_codes: ['pr-closed'] })]);
  await openPr(page);
  await expect(status(page)).toHaveText(ru('gate.readiness.closed.status'));
  await expect(page.getByTestId('pr-refresh')).toBeVisible();
});

test('when the gate judged a newer commit than the mirror holds, the details name the judged one', async ({
  page,
  stack,
}, testInfo) => {
  await prepared(stack, testInfo.workerIndex);
  const newer = 'e'.repeat(40);
  await answerGate(page, [gate({ head_sha: newer })]);
  await openPr(page);
  await page.getByTestId('pr-dev-details').locator('summary').click();
  await expect(page.getByTestId('pr-head-line')).toContainText(newer.slice(0, 7));
  await expect(page.getByTestId('pr-head-line')).not.toContainText(HEAD.slice(0, 7));
});

test('a verdict that cannot be confirmed is a reason of its own, and the role says so in the checks', async ({
  page,
  stack,
}, testInfo) => {
  await prepared(stack, testInfo.workerIndex);
  await answerGate(page, [
    gate({
      passed: false,
      missing: ['REVIEW: no verdict can be checked'],
      missing_codes: ['review-unchecked'],
    }),
  ]);
  await openPr(page);
  await expect(status(page)).toHaveText(ru('gate.readiness.not-ready.status'));
  await expect(card(page).getByTestId('readiness-reasons').locator('li')).toHaveText([
    ru('gate.readiness.reason.review-unchecked'),
  ]);
  await expect(card(page).getByTestId('readiness-checks').locator('[data-check="REVIEW"]')).toContainText(
    ru('gate.readiness.checks.status.unconfirmed'),
  );
  await expectAccessibleBothThemes(page, 'PR page, verdict cannot be confirmed');
});

test('a history that could not be read is «Не удалось проверить», even beside codes that would pass', async ({
  page,
  stack,
}, testInfo) => {
  await prepared(stack, testInfo.workerIndex);
  const urls = await answerGate(page, [
    gate({ missing: ['history unread'], missing_codes: ['security-history-unread'] }),
    gate(),
  ]);
  await openPr(page);
  await expect(status(page)).toHaveText(ru('gate.readiness.unchecked.status'));
  await expect(page.getByText(ru('gate.readiness.ready.status'))).toHaveCount(0);
  await card(page).getByTestId('readiness-retry').click();
  await expect(status(page)).toHaveText(ru('gate.readiness.ready.status'));
  expect(urls.at(-1)).toContain('fresh=1');
});

test('a long list of reasons on a short Mac screen leaves no scroll region without keyboard access', async ({
  page,
  stack,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'the pinned column is the Mac layout');
  await page.setViewportSize({ width: 1280, height: 700 });
  await prepared(stack, testInfo.workerIndex);
  const codes = [
    'qa-none',
    'review-changes',
    'security-none',
    'ci-fail',
    'branch-names-no-item',
    'qa-unchecked',
    'security-older',
    'head-repository-unknown',
  ] as const;
  await answerGate(page, [
    gate({ passed: false, ci: { state: 'fail' }, missing: [...codes], missing_codes: [...codes] }),
  ]);
  await openPr(page);
  await expect(card(page).getByTestId('readiness-reasons').locator('li')).toHaveCount(codes.length);
  await expectAccessibleBothThemes(page, 'PR page, eight reasons at 1280x700');
  // The whole card is reachable by scrolling the page itself.
  await page.keyboard.press('End');
  await expect(card(page).getByTestId('readiness-checks')).toBeInViewport();
});

test('on the GitHub tracker the details show the gate’s verdicts and the header the gate’s base', async ({
  page,
  stack,
}, testInfo) => {
  await prepared(stack, testInfo.workerIndex);
  await answerGate(page, [gate({ base: 'main' })]);
  await openPr(page);
  await expect(page.getByTestId('pr-meta')).toContainText(ru('gate.pr.into', { base: 'main' }));
  await expect(page.getByTestId('pr-meta')).not.toContainText(ru('gate.pr.into', { base: 'dev' }));
  await page.getByTestId('pr-dev-details').locator('summary').click();
  await expect(page.getByTestId('gate-verdicts').getByTestId('gate-verdict-value')).toHaveCount(2);
  await expect(page.getByText(ru('gate.verdicts.empty'))).toHaveCount(0);
});
