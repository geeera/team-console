import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { pushAlreadyOn, tapNotification, tapRecommendedAction } from './support/push';
import { seedSessionMember, signIn } from './support/session-owners';
import { apiClient, seed } from './support/stack';
import { createItem, patchItem, switchToConsoleTracker } from './support/tracker-seed';
import { fetchRoute, forwarded } from './support/route-body';

/**
 * A push for an owner decision (#1323 slice 4), end to end on the built Worker and the console tracker. A tap opens the
 * exact card, ready to answer. The «Как рекомендовано» button only navigates to `/p/:slug/questions/recommended#n`;
 * the page reads the item again, opens the confirmation, and rewrites the URL to `#n`, so a reload never reopens it.
 * Only «Подтвердить» writes, `via: 'push'`. An item that changed shows «Вопрос изменился», a gone one the gone note,
 * and a member sees no controls. The payload itself (title, body, the button) is the hooks Worker's, pinned by
 * `message.spec.ts`, `map-event.spec.ts` and `routes/github.spec.ts` (the local stack runs no hooks Worker).
 */
test.describe.configure({ mode: 'serial' });

const SLUG = 'team-console';
const QUESTIONS = `/p/${SLUG}/questions`;
const QUESTIONS_READ = `**/api/v1/projects/${SLUG}/questions`;
const DECISIONS = `**/api/v1/projects/${SLUG}/items/*/decisions`;
const BODY =
  'Groomed by the PM.\n\n## Questions for the owner\n\n**Q1. Which storage do we use?**\n' +
  '- (a) Cloudflare R2, free up to 10 GB (recommended)\n- (b) Self-hosted SeaweedFS\n\n' +
  '**Q2. Who can answer from the phone?**\n- (a) The owner only (recommended)\n- (b) The owner and an approver\n';

interface Seeded {
  readonly tap: number;
  readonly button: number;
  readonly inApp: number;
  readonly changed: number;
}
let seeded: Seeded = { tap: 0, button: 0, inApp: 0, changed: 0 };

interface Written {
  readonly status: number;
  readonly body: Record<string, unknown>;
  readonly request: Record<string, unknown>;
}

/** Every decision the page sends, with the Worker's answer, read as it passes. */
async function recordDecisions(page: Page): Promise<Written[]> {
  const written: Written[] = [];
  await page.route(DECISIONS, async (route) => {
    if (route.request().method() !== 'POST') {
      await route.fallback();
      return;
    }
    const fetched = await fetchRoute(route);
    const text = fetched.text();
    // Evidence for the PR: the request the confirmation sent and the Worker's answer.
    console.log(
      `PUSH-DECISION ${route.request().postData() ?? ''} -> ${String(fetched.response.status())} ${text}`,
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

/** How many times the page read the project's questions; `onRead` runs once a read's answer is in, before the page. */
async function countReads(page: Page, onRead?: (index: number) => Promise<void>): Promise<() => number> {
  let reads = 0;
  await page.route(QUESTIONS_READ, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    const fetched = await fetchRoute(route);
    const index = reads;
    reads += 1;
    await onRead?.(index);
    await route.fulfill(forwarded(fetched));
  });
  return () => reads;
}

const row = (page: Page, number: number): Locator => page.locator(`li[data-number="${String(number)}"]`);
const recommendedSheet = (page: Page): Locator =>
  page.getByRole('alertdialog', { name: ru('answer.decision.confirm.recommendedTitle') });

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
    for (const name of ['needs:owner', 'owner:scope']) {
      const label = await api.post(`/api/v1/projects/${SLUG}/labels`, {
        data: { name, color: 'b60205' },
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      });
      expect([201, 409], await label.text()).toContain(label.status());
    }
    const item = (title: string): Promise<number> =>
      createItem(api, SLUG, { title, kind: 'chore', body: BODY, labels: ['needs:owner', 'owner:scope'] });
    seeded = {
      tap: await item('Pick the storage'),
      button: await item('Pick who answers'),
      inApp: await item('Pick the region'),
      changed: await item('Questions edited after the push'),
    };
  } finally {
    await api.dispose();
  }
});

test('a tap on the push opens the exact card ready to answer: in view, title focused, the recommendation chosen', async ({
  page,
  context,
  stack,
}) => {
  await pushAlreadyOn(stack, context);
  const written = await recordDecisions(page);
  await page.goto('/needs-you');
  await expect(row(page, seeded.tap)).toBeVisible();

  await tapNotification(page, `${QUESTIONS}#${String(seeded.tap)}`);

  await expect(page).toHaveURL(new RegExp(`${QUESTIONS}#${String(seeded.tap)}$`));
  const card = row(page, seeded.tap);
  await expect(card.locator('tc-card')).toHaveClass(/\btc-arrival\b/);
  await expect(card.locator('[tc-card-title]')).toBeFocused();
  await expect(card.locator('tc-card')).toBeInViewport();
  await expect(card.getByRole('radio', { name: /Cloudflare R2/ })).toBeChecked();
  await expect(card.getByRole('radio', { name: /The owner only/ })).toBeChecked();
  await expect(card.getByRole('button', { name: ru('answer.decision.asRecommended') })).toBeVisible();
  await expect(page.getByRole('alertdialog'), 'a tap opens no confirmation').toHaveCount(0);
  expect(written).toEqual([]);
  await expectAccessible(page, 'Questions, arrived by a push tap');
});

test('the button’s URL reads the item again, opens the confirmation, rewrites to #n; only «Подтвердить» writes, via push', async ({
  page,
  stack,
}) => {
  const written = await recordDecisions(page);
  const reads = await countReads(page);
  const number = seeded.button;

  // What ngsw's `navigateLastFocusedOrOpen` does for the button: the app opens on its URL.
  await page.goto(`${QUESTIONS}/recommended#${String(number)}`);

  const sheet = recommendedSheet(page);
  await expect(sheet).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${QUESTIONS}#${String(number)}$`));
  expect(reads(), 'the list read, then the item read again before the sheet').toBe(2);
  await expect(sheet.getByTestId('decision-lines').locator('li')).toHaveCount(2);
  await expect(sheet.getByTestId('decision-effect')).toHaveCount(0);
  await expect(
    sheet.getByRole('heading', { name: ru('answer.decision.confirm.recommendedTitle') }),
  ).toBeFocused();
  expect(written, 'opening the URL writes nothing').toEqual([]);
  await expectAccessible(page, 'Questions, push confirmation sheet');

  await sheet.getByRole('button', { name: ru('answer.decision.confirm.ok') }).click();

  await expect(sheet).toHaveCount(0);
  const card = row(page, number);
  await expect(card.locator('tc-receipt').getByTestId('receipt-status')).toHaveText(
    ru('answer.receipt.status.decided'),
  );
  expect(written.map((entry) => entry.status)).toEqual([201]);
  expect(written[0]?.request).toMatchObject({
    command: 'approve',
    via: 'push',
    decision: {
      confirmed: true,
      choices: [
        { number: 1, letter: 'a' },
        { number: 2, letter: 'a' },
      ],
    },
  });
  const api = await apiClient(stack);
  try {
    const [decision, ...more] = await recorded(api, number);
    expect(more).toEqual([]);
    expect(decision).toMatchObject({
      via: 'push',
      questions: [
        { number: 1, recommended: 'a', chosen: 'a' },
        { number: 2, recommended: 'a', chosen: 'a' },
      ],
    });
  } finally {
    await api.dispose();
  }

  // The history holds `#n` only: a reload shows the receipt, never the confirmation again.
  await page.reload();
  await expect(row(page, number)).toBeVisible();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${QUESTIONS}#${String(number)}$`));
});

test('the button tapped while the app is open opens the same confirmation; going back writes nothing', async ({
  page,
  context,
  stack,
}) => {
  await pushAlreadyOn(stack, context);
  const written = await recordDecisions(page);
  await page.goto('/needs-you');
  await expect(row(page, seeded.inApp)).toBeVisible();

  await tapRecommendedAction(page, SLUG, seeded.inApp);

  const sheet = recommendedSheet(page);
  await expect(sheet).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${QUESTIONS}#${String(seeded.inApp)}$`));
  await sheet.getByRole('button', { name: ru('answer.decision.confirm.back') }).click();
  await expect(sheet).toHaveCount(0);
  const card = row(page, seeded.inApp);
  // Back on the card, on the button the sheet came from: still ready to answer.
  await expect(card.getByRole('button', { name: ru('answer.decision.asRecommended') })).toBeFocused();
  expect(written).toEqual([]);
  const api = await apiClient(stack);
  try {
    expect(await recorded(api, seeded.inApp)).toEqual([]);
  } finally {
    await api.dispose();
  }
});

test('questions changed since the push: «Вопрос изменился» over the current text, no confirmation, nothing written', async ({
  page,
  stack,
}) => {
  const written = await recordDecisions(page);
  const api = await apiClient(stack);
  try {
    // The team edits the questions right after the page first read them: the re-read sees the new text.
    await countReads(page, async (index) => {
      if (index === 0) {
        await patchItem(api, SLUG, seeded.changed, {
          body: BODY.replace('Which storage do we use?', 'Which storage do we use for previews?'),
        });
      }
    });
    await page.goto(`${QUESTIONS}/recommended#${String(seeded.changed)}`);

    const card = row(page, seeded.changed);
    const banner = card.getByTestId('decision-banner');
    await expect(banner).toHaveAttribute('data-banner', 'changed');
    await expect(banner.getByRole('heading', { name: ru('answer.decision.changed.title') })).toBeFocused();
    await expect(card.locator('fieldset').first()).toContainText('Which storage do we use for previews?');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`${QUESTIONS}#${String(seeded.changed)}$`));
    expect(written).toEqual([]);
    expect(await recorded(api, seeded.changed)).toEqual([]);
    await expectAccessible(page, 'Questions, push arrival on changed questions');
  } finally {
    await api.dispose();
  }
});

test('an item that no longer waits shows the gone note and no confirmation', async ({ page }) => {
  const written = await recordDecisions(page);
  await page.goto(`${QUESTIONS}/recommended#9999`);

  const gone = page.getByTestId('push-gone');
  await expect(gone).toBeVisible();
  await expect(gone).toBeFocused();
  await expect(gone.getByRole('heading', { name: ru('push.arrive.goneTitle', { n: 9999 }) })).toBeVisible();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${QUESTIONS}#9999$`));
  expect(written).toEqual([]);
});

test('a member who opens the button’s URL sees the card with no controls and no confirmation', async ({
  page,
  context,
}, testInfo) => {
  const member = await seedSessionMember(testInfo.workerIndex, 'teammate');
  await signIn(context, member);
  const written = await recordDecisions(page);
  await page.goto(`${QUESTIONS}/recommended#${String(seeded.changed)}`);

  const card = row(page, seeded.changed);
  await expect(card.getByTestId('member-note')).toHaveText(ru('questions.ownerQuestions.memberNote'));
  await expect(card.getByRole('radio')).toHaveCount(0);
  await expect(card.locator('[data-command]')).toHaveCount(0);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${QUESTIONS}#${String(seeded.changed)}$`));
  expect(written).toEqual([]);
  await expectAccessible(page, 'Questions, member arrived by the push button');
});
