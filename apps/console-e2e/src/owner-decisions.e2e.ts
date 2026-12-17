import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { seedSessionMember, signIn } from './support/session-owners';
import { apiClient, seed } from './support/stack';
import { createItem, patchItem, switchToConsoleTracker } from './support/tracker-seed';
import { fetchRoute, forwarded } from './support/route-body';

/**
 * One-tap owner decisions on the option card (#1323 slice 2b), on the built Worker and the console tracker: the
 * recommended options come preselected and «Как рекомендовано» records them; a changed option reaches the server's
 * record; a money item writes only from its confirmation sheet; a body edited while the card was open is refused as
 * «Вопрос изменился» and nothing is recorded; a member reads the questions with no controls. Each test reads the
 * Worker's answer as it passes (`page.route` + `route.fetch()`), so the record is checked, not only the screen.
 */
test.describe.configure({ mode: 'serial' });

const SLUG = 'team-console';
const QUESTIONS = `/p/${SLUG}/questions`;
const DECISIONS = `**/api/v1/projects/${SLUG}/items/*/decisions`;
const BODY =
  'Groomed by the PM.\n\n## Questions for the owner\n\n**Q1. Which storage do we use?**\n' +
  '- (a) Cloudflare R2, free up to 10 GB (recommended)\n- (b) Self-hosted SeaweedFS\n\n' +
  '**Q2. Who can answer from the phone?**\n- (a) The owner only (recommended)\n- (b) The owner and an approver\n';

interface Seeded {
  readonly recommended: number;
  readonly changed: number;
  readonly money: number;
  readonly stale: number;
}
let seeded: Seeded = { recommended: 0, changed: 0, money: 0, stale: 0 };

interface Written {
  readonly status: number;
  readonly body: Record<string, unknown>;
  readonly request: Record<string, unknown>;
}

/** Every decision POST of the page, with what the Worker answered. */
async function recordDecisions(page: Page): Promise<Written[]> {
  const written: Written[] = [];
  await page.route(DECISIONS, async (route) => {
    if (route.request().method() !== 'POST') {
      await route.fallback();
      return;
    }
    const fetched = await fetchRoute(route);
    const text = fetched.text();
    // Evidence for the PR: the request the card sent and the Worker's answer.
    console.log(
      `OPTION-CARD ${route.request().postData() ?? ''} -> ${String(fetched.response.status())} ${text}`,
    );
    written.push({
      status: fetched.response.status(),
      body: JSON.parse(text) as Record<string, unknown>,
      request: route.request().postDataJSON() as Record<string, unknown>,
    });
    await route.fulfill(forwarded(fetched));
  });
  return written;
}

const row = (page: Page, number: number): Locator => page.locator(`li[data-number="${String(number)}"]`);
/** The card's question fieldsets; the actions row and «Подробнее» are groups too. */
const questionGroups = (card: Locator): Locator => card.locator('fieldset');

async function recorded(api: APIRequestContext, number: number): Promise<Record<string, unknown>[]> {
  const listed = await api.get(`/api/v1/projects/${SLUG}/items/TC-${String(number)}/decisions`);
  return ((await listed.json()) as { decisions: Record<string, unknown>[] }).decisions;
}

test.beforeAll(async ({ stack }, testInfo) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console']);
  await switchToConsoleTracker(testInfo.workerIndex, SLUG, 'TC');
  const api = await apiClient(stack);
  try {
    for (const name of ['needs:owner', 'owner:scope', 'owner:money']) {
      const label = await api.post(`/api/v1/projects/${SLUG}/labels`, {
        data: { name, color: 'b60205' },
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      });
      expect([201, 409], await label.text()).toContain(label.status());
    }
    const item = (title: string, category: string): Promise<number> =>
      createItem(api, SLUG, {
        title,
        kind: 'chore',
        body: BODY,
        labels: ['needs:owner', `owner:${category}`],
      });
    seeded = {
      recommended: await item('Pick the storage', 'scope'),
      changed: await item('Pick who answers', 'scope'),
      money: await item('Pay for storage', 'money'),
      stale: await item('Questions edited meanwhile', 'scope'),
    };
  } finally {
    await api.dispose();
  }
});

test('the recommended options come preselected, one group per question; «Как рекомендовано» records them in one tap', async ({
  page,
  stack,
}) => {
  const written = await recordDecisions(page);
  await page.goto(QUESTIONS);
  const card = row(page, seeded.recommended);
  const first = card.getByRole('group', {
    name: `${ru('questions.ownerQuestions.number', { n: 1 })} Which storage do we use?`,
  });
  await expect(first).toBeVisible();
  await expect(questionGroups(card)).toHaveCount(2);
  await expect(first.getByRole('radio', { name: /Cloudflare R2/ })).toBeChecked();
  await expect(
    card
      .getByRole('group')
      .nth(1)
      .getByRole('radio', { name: /The owner only/ }),
  ).toBeChecked();
  await expect(card.locator('ol')).toHaveCount(0);
  await expectAccessible(page, 'Questions, option card');

  await card.getByRole('button', { name: ru('answer.decision.asRecommended') }).click();

  const receipt = card.locator('tc-receipt');
  await expect(receipt.getByTestId('receipt-status')).toHaveText(ru('answer.receipt.status.decided'));
  await expect(receipt.getByTestId('receipt-decided')).toContainText(
    ru('answer.decision.receipt.recommended'),
  );
  expect(written).toHaveLength(1);
  expect(written[0]?.status).toBe(201);
  expect(written[0]?.request).toMatchObject({
    command: 'approve',
    text: ru('answer.decision.asRecommended'),
    via: 'web',
    decision: {
      confirmed: false,
      choices: [
        { number: 1, letter: 'a' },
        { number: 2, letter: 'a' },
      ],
    },
  });
  expect(written[0]?.body).toMatchObject({
    categories: ['scope'],
    questions: [
      { number: 1, recommended: 'a', chosen: 'a' },
      { number: 2, recommended: 'a', chosen: 'a' },
    ],
  });
  const api = await apiClient(stack);
  try {
    expect(await recorded(api, seeded.recommended)).toHaveLength(1);
  } finally {
    await api.dispose();
  }
});

test('a changed option is named, summed up and recorded as the owner chose it, with the comment', async ({
  page,
  stack,
}) => {
  const written = await recordDecisions(page);
  await page.goto(QUESTIONS);
  const card = row(page, seeded.changed);
  const second = questionGroups(card).nth(1);
  await second.getByRole('radio', { name: /The owner and an approver/ }).check();

  await expect(card.getByTestId('option-changed')).toHaveText(
    new RegExp(ru('questions.ownerQuestions.changed', { letter: 'a' }).replace(/[().]/g, '\\$&')),
  );
  await expect(card.getByTestId('option-summary')).toBeVisible();
  await card.getByTestId('option-comment').fill('Approver too, from the start.');
  await expectAccessible(page, 'Questions, option card with a changed option');
  await card.getByRole('button', { name: ru('answer.decision.answerSo') }).click();

  await expect(card.locator('tc-receipt').getByTestId('receipt-decided')).toContainText(
    ru('answer.decision.receipt.changedOne', { n: 2, letter: 'b' }),
  );
  expect(written.map((entry) => entry.status)).toEqual([201]);
  expect(written[0]?.request).toMatchObject({ text: 'Approver too, from the start.' });
  const api = await apiClient(stack);
  try {
    const [decision] = await recorded(api, seeded.changed);
    expect(decision).toMatchObject({
      command: 'approve',
      text: 'Approver too, from the start.',
      questions: [
        { number: 1, recommended: 'a', chosen: 'a' },
        { number: 2, recommended: 'a', chosen: 'b' },
      ],
    });
  } finally {
    await api.dispose();
  }
});

test('a money item writes only from its confirmation sheet: going back writes nothing, «Подтвердить» does', async ({
  page,
  stack,
}) => {
  const written = await recordDecisions(page);
  await page.goto(QUESTIONS);
  const card = row(page, seeded.money);
  await expect(card.getByTestId('category-chip')).toHaveText(ru('questions.category.money'));
  const primary = card.getByRole('button', { name: ru('answer.decision.asRecommended') });

  await primary.click();
  const sheet = page.getByRole('alertdialog', { name: ru('answer.decision.confirm.money.title') });
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText(ru('answer.decision.confirm.money.effect'));
  await expect(sheet.getByTestId('decision-lines').locator('li')).toHaveCount(2);
  await expectAccessible(page, 'Questions, money confirmation sheet');
  await sheet.getByRole('button', { name: ru('answer.decision.confirm.back') }).click();
  await expect(sheet).toHaveCount(0);
  await expect(primary).toBeFocused();
  expect(written).toEqual([]);

  await primary.click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: ru('answer.decision.confirm.ok') })
    .click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(card.locator('tc-receipt').getByTestId('receipt-status')).toHaveText(
    ru('answer.receipt.status.decided'),
  );
  expect(written.map((entry) => entry.status)).toEqual([201]);
  expect(written[0]?.request).toMatchObject({ decision: { confirmed: true } });
  expect(written[0]?.body).toMatchObject({ categories: ['money'] });
  const api = await apiClient(stack);
  try {
    expect(await recorded(api, seeded.money)).toHaveLength(1);
  } finally {
    await api.dispose();
  }
});

test('a body edited while the card was open is «Вопрос изменился»: nothing recorded, the current questions shown', async ({
  page,
  stack,
}) => {
  const written = await recordDecisions(page);
  await page.goto(QUESTIONS);
  const card = row(page, seeded.stale);
  await card
    .getByRole('group')
    .nth(1)
    .getByRole('radio', { name: /The owner and an approver/ })
    .check();

  const api = await apiClient(stack);
  try {
    await patchItem(api, SLUG, seeded.stale, {
      body: BODY.replace('Which storage do we use?', 'Which storage do we use for previews?'),
    });
    await card.getByRole('button', { name: ru('answer.decision.answerSo') }).click();

    const banner = card.getByTestId('decision-banner');
    await expect(banner).toHaveAttribute('data-banner', 'changed');
    await expect(banner).toContainText(ru('answer.decision.changed.title'));
    await expect(questionGroups(card).first()).toContainText('Which storage do we use for previews?');
    await expect(card.getByTestId('option-changed')).toHaveCount(0);
    await expect(card.getByRole('button', { name: ru('answer.decision.asRecommended') })).toBeVisible();
    expect(written.map((entry) => entry.status)).toEqual([409]);
    expect(written[0]?.body).toMatchObject({ type: 'https://team-console/problems/question-changed' });
    expect(await recorded(api, seeded.stale)).toEqual([]);
    await expectAccessible(page, 'Questions, «Вопрос изменился»');
  } finally {
    await api.dispose();
  }
});

test('the card reflows at 320 px: nothing in it scrolls sideways or runs past the screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto(QUESTIONS);
  const card = row(page, seeded.stale);
  await expect(questionGroups(card).first()).toBeVisible();
  // The card only: the shell's top bar is outside this change (follow-up noted on #1323).
  const fits = await card.evaluate((element) => {
    const parts = [element, ...element.querySelectorAll<HTMLElement>('fieldset, label, textarea, button')];
    return parts.every(
      (part) => part.scrollWidth <= part.clientWidth + 1 && part.getBoundingClientRect().right <= 320,
    );
  });
  expect(fits).toBe(true);
});

test('a member reads the questions with no controls, and «Решает владелец аккаунта.»', async ({
  page,
  context,
}, testInfo) => {
  const member = await seedSessionMember(testInfo.workerIndex, 'teammate');
  await signIn(context, member);
  await page.goto(QUESTIONS);
  const card = row(page, seeded.stale);
  await expect(card.getByTestId('member-note')).toHaveText(ru('questions.ownerQuestions.memberNote'));
  await expect(card.getByTestId('owner-questions')).toContainText('Which storage do we use for previews?');
  await expect(card.getByRole('radio')).toHaveCount(0);
  await expect(card.locator('[data-command]')).toHaveCount(0);
  await expectAccessible(page, 'Questions, member');
});
