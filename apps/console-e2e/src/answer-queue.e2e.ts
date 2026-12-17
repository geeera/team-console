import type { APIRequestContext, Locator, Page, TestInfo } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { settled } from './support/motion';
import { seedSessionMember, signIn } from './support/session-owners';
import { apiClient, seed, type Stack } from './support/stack';
import { createItem, patchItem, switchToConsoleTracker } from './support/tracker-seed';
import { fetchRoute, forwarded } from './support/route-body';

/**
 * «Ответить по очереди» (#1323 slice 3) on the built Worker, over five option cards of two console-tracker projects:
 * the owner answers one, the next card comes with «Пропустить» and «2 из 5»; a skip writes nothing; the queue ends
 * on the clear desk, or with the skipped ones to go through; an item closed meanwhile is passed over and said so;
 * Back, Escape and «Закрыть» leave in one step, asking first over an unsent choice. Every decision POST is read as it
 * passes (`page.route` + `route.fetch()`), so the writes are counted, not only the screen.
 */
test.describe.configure({ mode: 'serial' });

const PROJECTS = [
  { slug: 'team-console', prefix: 'TC', titles: ['Pick the storage', 'Pick who answers', 'Pick the region'] },
  { slug: 'private-product', prefix: 'PP', titles: ['Pick the plan', 'Pick the domain'] },
] as const;
const DECISIONS = '**/api/v1/projects/*/items/*/decisions';
const BODY =
  'Groomed by the PM.\n\n## Questions for the owner\n\n**Q1. Which option do we take?**\n' +
  '- (a) The first one (recommended)\n- (b) The second one\n';

interface SeededItem {
  readonly slug: string;
  readonly number: number;
  readonly title: string;
}
let seeded: SeededItem[] = [];

async function seedQueue(stack: Stack, testInfo: TestInfo): Promise<void> {
  await seed(
    stack,
    PROJECTS.map((project) => `geeera/${project.slug}`),
  );
  const items: SeededItem[] = [];
  const api = await apiClient(stack);
  try {
    for (const project of PROJECTS) {
      await switchToConsoleTracker(testInfo.workerIndex, project.slug, project.prefix);
      for (const name of ['needs:owner', 'owner:scope']) {
        const label = await api.post(`/api/v1/projects/${project.slug}/labels`, {
          data: { name, color: 'b60205' },
          headers: { 'Idempotency-Key': crypto.randomUUID() },
        });
        expect([201, 409], await label.text()).toContain(label.status());
      }
      for (const title of project.titles) {
        const number = await createItem(api, project.slug, {
          title,
          kind: 'chore',
          body: BODY,
          labels: ['needs:owner', 'owner:scope'],
        });
        items.push({ slug: project.slug, number, title });
      }
    }
  } finally {
    await api.dispose();
  }
  seeded = items;
}

/** Every decision the page writes, with the Worker's status. */
async function recordDecisions(page: Page): Promise<number[]> {
  const statuses: number[] = [];
  await page.route(DECISIONS, async (route) => {
    if (route.request().method() !== 'POST') {
      await route.fallback();
      return;
    }
    const fetched = await fetchRoute(route);
    const text = fetched.text();
    console.log(`QUEUE-DECISION ${route.request().url()} -> ${String(fetched.response.status())} ${text}`);
    statuses.push(fetched.response.status());
    await route.fulfill(forwarded(fetched));
  });
  return statuses;
}

const queue = (page: Page): Locator => page.getByRole('dialog', { name: new RegExp(ru('queue.title')) });
const card = (page: Page): Locator => queue(page).getByTestId('queue-card');
const cardTitle = (page: Page): Locator => card(page).locator('[tc-card-title]');
const position = (page: Page, pos: number, total: number): Locator =>
  queue(page).locator('.tc-sheet__subtitle', { hasText: ru('queue.position', { pos, total }) });

async function openQueue(page: Page, total: number): Promise<void> {
  const start = page.getByTestId('queue-start');
  await expect(start).toHaveText(ru('queue.start', { n: total }));
  await start.click();
  await expect(queue(page)).toBeVisible();
  await expect(position(page, 1, total)).toBeVisible();
  await expect(cardTitle(page)).toBeFocused();
}

async function answerAsRecommended(page: Page): Promise<void> {
  // The answer row is pinned in the queue's footer (slice 3b), not inside the card.
  await queue(page)
    .getByRole('button', { name: ru('answer.decision.asRecommended') })
    .click();
}

async function closeItem(stack: Stack, item: SeededItem): Promise<void> {
  const api: APIRequestContext = await apiClient(stack);
  try {
    await patchItem(api, item.slug, item.number, { state: 'closed', closedReason: 'not-planned' });
  } finally {
    await api.dispose();
  }
}

test.beforeEach(async ({ stack }, testInfo) => {
  requireLocalStack(stack);
  await seedQueue(stack, testInfo);
});

test('after an answer the next card opens with «Пропустить» and «2 из 5»; a skip writes nothing; the end offers the skipped', async ({
  page,
}, testInfo) => {
  const written = await recordDecisions(page);
  await page.goto('/needs-you');
  await openQueue(page, 5);
  await expect(card(page)).toHaveCount(1);
  await expectAccessible(page, 'Queue, first card');

  await answerAsRecommended(page);
  // The stamp holds on the answered card, then the next one takes its place and focus.
  await expect(card(page).locator('tc-card.tc-card--stamped')).toBeVisible();
  await expect(position(page, 2, 5)).toBeVisible();
  await expect(cardTitle(page)).toBeFocused();
  await expect(cardTitle(page)).toHaveAccessibleDescription(ru('queue.position', { pos: 2, total: 5 }));
  await expect(queue(page).getByTestId('queue-skip')).toHaveText(ru('queue.skip'));
  await expect(queue(page).getByTestId('queue-announcement')).toContainText(
    ru('queue.announceNext', { pos: 2, total: 5, title: seeded[1]?.title ?? '' }),
  );
  expect(written).toEqual([201]);
  await page.screenshot({ path: testInfo.outputPath('queue-2-of-5.png') });

  for (let pos = 2; pos <= 5; pos += 1) {
    await queue(page).getByTestId('queue-skip').click();
    if (pos < 5) {
      await expect(position(page, pos + 1, 5)).toBeVisible();
      await expect(cardTitle(page)).toBeFocused();
    }
  }
  expect(written).toEqual([201]);

  const end = queue(page).getByTestId('queue-end');
  await expect(end).toHaveAttribute('data-end', 'summary');
  await expect(end).toContainText(ru('queue.endSkipped', { answered: 1, skipped: 4 }));
  await expect(end).toBeFocused();
  await expectAccessible(page, 'Queue, end with skips');
  await page.screenshot({ path: testInfo.outputPath('queue-end-skipped.png') });

  await queue(page).getByTestId('queue-review-skipped').click();
  await expect(position(page, 1, 4)).toBeVisible();
  await expect(cardTitle(page)).toBeFocused();
});

test('answering every card ends on the clear desk; «Закрыть» leaves focus on the list', async ({
  page,
}, testInfo) => {
  const written = await recordDecisions(page);
  await page.goto('/needs-you');
  await openQueue(page, 5);
  for (let pos = 1; pos <= 5; pos += 1) {
    if (pos > 1) {
      await expect(position(page, pos, 5)).toBeVisible();
    }
    await answerAsRecommended(page);
  }
  const end = queue(page).getByTestId('queue-end');
  await expect(end).toHaveAttribute('data-end', 'clear');
  await expect(end.getByTestId('desk-stamp')).toHaveText(ru('needsYou.clear.stamp'));
  await expect(end).toContainText(ru('needsYou.clear.title'));
  await expect(end).toBeFocused();
  expect(written).toEqual([201, 201, 201, 201, 201]);
  await expectAccessible(page, 'Queue, clear desk');
  await page.screenshot({ path: testInfo.outputPath('queue-end-clear.png') });

  await end.getByTestId('queue-close').click();
  await expect(queue(page)).toBeHidden();
  await expect(page).toHaveURL(/\/needs-you$/);
  // The entry button went with the last answers: focus is on the list, never on the page body.
  await expect(page.getByTestId('queue-start')).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
});

test('an item closed while it waited its turn is passed over and said so; the total drops by one', async ({
  page,
  stack,
}) => {
  await page.goto('/needs-you');
  await openQueue(page, 5);
  const second = seeded[1];
  if (second === undefined) {
    throw new Error('seeded queue is short');
  }
  await closeItem(stack, second);

  await answerAsRecommended(page);
  await expect(position(page, 2, 4)).toBeVisible();
  await expect(card(page)).toHaveAttribute('data-number', String(seeded[2]?.number));
  await expect(queue(page).getByTestId('queue-announcement')).toContainText(
    ru('queue.goneSkipped', { n: second.number }),
  );
});

test('Back leaves the queue in one step; Escape over an unsent choice asks «Выйти без ответа?» first', async ({
  page,
}) => {
  await page.goto('/needs-you');
  await openQueue(page, 5);
  await page.goBack();
  await expect(queue(page)).toBeHidden();
  await expect(page).toHaveURL(/\/needs-you$/);
  await expect(page.getByTestId('queue-start')).toBeFocused();

  await page.getByTestId('queue-start').click();
  await expect(queue(page)).toBeVisible();
  await card(page)
    .getByRole('radio', { name: /The second one/ })
    .check();
  await page.keyboard.press('Escape');
  const leave = page.getByRole('alertdialog', { name: ru('queue.leave.title') });
  await expect(leave).toBeVisible();
  await expect(leave).toContainText(ru('queue.leave.message'));
  await expectAccessible(page, 'Queue, leave question');
  await leave.getByRole('button', { name: ru('queue.leave.stay') }).click();
  await expect(leave).toBeHidden();
  await expect(queue(page)).toBeVisible();
  await expect(card(page).getByRole('radio', { name: /The second one/ })).toBeChecked();

  await page.goBack();
  await expect(leave).toBeVisible();
  await leave.getByRole('button', { name: ru('queue.leave.ok') }).click();
  await expect(queue(page)).toBeHidden();
  await expect(page).toHaveURL(/\/needs-you$/);
});

test('the phone head reads «Закрыть» · «По очереди» · «Пропустить», in that keyboard order', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'the phone head');
  await page.goto('/needs-you');
  await openQueue(page, 5);
  const order = await queue(page).evaluate((dialog) =>
    [...dialog.querySelectorAll<HTMLElement>('button, [href], input, textarea')]
      .filter((element) => element.closest('[tc-question-actions], tc-question-card') === null)
      .map((element) => element.textContent?.trim() ?? ''),
  );
  expect(order.slice(0, 2)).toEqual([ru('ui.close'), ru('queue.skip')]);
  await page.screenshot({ path: testInfo.outputPath('queue-phone.png') });
});

test('the answer row stays pinned in view on a long card: a bottom bar on the phone, the dialog footer on the Mac', async ({
  page,
  stack,
}, testInfo) => {
  const first = seeded[0];
  if (first === undefined) {
    throw new Error('nothing seeded');
  }
  const questions = Array.from(
    { length: 8 },
    (_, index) =>
      `**Q${String(index + 1)}. Which option do we take for part ${String(index + 1)} of the plan?**\n` +
      '- (a) The first one, kept as it is today (recommended)\n- (b) The second one, rebuilt from scratch\n',
  ).join('\n');
  const api = await apiClient(stack);
  try {
    await patchItem(api, first.slug, first.number, {
      body: `Groomed by the PM.\n\n## Questions for the owner\n\n${questions}`,
    });
  } finally {
    await api.dispose();
  }

  await page.goto('/needs-you');
  await openQueue(page, 5);
  await expect(card(page).locator('fieldset')).toHaveCount(8);
  const primary = queue(page).getByRole('button', { name: ru('answer.decision.asRecommended') });
  const foot = queue(page).locator('.tc-sheet__foot');
  await expect(foot.getByRole('button', { name: ru('answer.decision.asRecommended') })).toBeVisible();
  await expect(card(page).getByRole('button', { name: ru('answer.decision.asRecommended') })).toHaveCount(0);
  // The sheet rises from below the screen: a box read on the way is pixels low (#1451), so measure where it lands.
  await settled(page);

  const viewport = page.viewportSize();
  if (viewport === null) {
    throw new Error('no viewport');
  }
  const isPhone = testInfo.project.name === 'iphone';
  if (isPhone) {
    expect(viewport.width).toBe(390);
    // The card is longer than the screen, and the row is in view at its top and at its end.
    const scroller = queue(page).locator('.queue__scroll');
    expect(await scroller.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
    await expect(primary).toBeInViewport({ ratio: 1 });
    await scroller.evaluate((element) => element.scrollTo(0, element.scrollHeight / 2));
    await expect(primary).toBeInViewport({ ratio: 1 });
    const bar = await foot.boundingBox();
    expect(bar).not.toBeNull();
    expect((bar?.height ?? Infinity) <= viewport.height * 0.25).toBe(true);
    expect(Math.round((bar?.y ?? 0) + (bar?.height ?? 0))).toBe(viewport.height);
  } else {
    await expect(primary).toBeInViewport({ ratio: 1 });
    const order = await foot.evaluate((element) =>
      [...element.querySelectorAll('button')].map(
        (button) => button.getAttribute('data-testid') ?? button.getAttribute('data-command'),
      ),
    );
    expect(order).toEqual(['queue-skip', 'approve', 'reject']);
  }
  await expectAccessible(page, 'Queue, long card with the pinned answer row');
  await page.screenshot({ path: testInfo.outputPath(isPhone ? 'pinned-phone.png' : 'pinned-mac.png') });
});

test('a project’s Questions offer the queue for its own items; a receipt offers the rest after it', async ({
  page,
}) => {
  await page.goto('/p/team-console/questions');
  await expect(page.getByTestId('queue-start')).toHaveText(ru('queue.start', { n: 3 }));

  const first = seeded[0];
  const row = page.locator(`li[data-number="${String(first?.number)}"]`);
  await row.getByRole('button', { name: ru('answer.decision.asRecommended') }).click();
  const more = row.getByTestId('receipt-queue');
  await expect(more).toHaveText(ru('answer.receipt.moreWaiting', { n: 2 }));
  await more.click();
  await expect(position(page, 1, 2)).toBeVisible();
  await expect(card(page)).toHaveAttribute('data-number', String(seeded[1]?.number));
});

test('a member gets no queue', async ({ page, context }, testInfo) => {
  const member = await seedSessionMember(testInfo.workerIndex, 'teammate');
  await signIn(context, member);
  await page.goto('/needs-you');
  await expect(page.locator('tc-question-card').first()).toBeVisible();
  await expect(page.getByTestId('queue-start')).toHaveCount(0);
});
