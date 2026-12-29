import type { Locator, Page } from '@playwright/test';
import { CHAT_SUGGESTION_KEYS } from '@console/widgets/chat-thread/testing';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { seed } from './support/stack';
import { localD1 } from './support/tracker-seed';

/**
 * The empty PM chat (#1532, UX audit C2 of #1423): suggested first messages as chips right above the composer,
 * which sits directly under the empty state; a chip fills the composer (the persisted draft) and sends nothing.
 * Once the thread has messages the chips are gone and the composer is back at the bottom of the screen (#1518).
 */

const SLUG = 'team-console';
const CHAT_PATH = `/api/v1/projects/${SLUG}/chat`;
// #1536: shared with the widget through `@console/widgets/chat-thread/testing`, a plain-TS entry the e2e can load.
const SUGGESTION_KEYS = CHAT_SUGGESTION_KEYS;

/** Vertical room between the bottom of `upper` and the top of `lower`, in CSS pixels. */
async function gapBetween(upper: Locator, lower: Locator): Promise<number> {
  const top = await upper.boundingBox();
  const bottom = await lower.boundingBox();
  if (top === null || bottom === null) {
    throw new Error('both blocks must be rendered');
  }
  return bottom.y - (top.y + top.height);
}

/** Every write the page sends to the chat route, so a spec can say none went out. */
function chatPosts(page: Page): string[] {
  const posts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.startsWith(CHAT_PATH)) {
      posts.push(request.url());
    }
  });
  return posts;
}

test.beforeEach(({ stack }) => {
  requireLocalStack(stack);
});

test('an empty thread offers suggestions right above the composer; a chip fills it, sends nothing and survives a reload', async ({
  page,
  stack,
}) => {
  await seed(stack, ['geeera/team-console']);
  const posts = chatPosts(page);
  await page.goto(`/p/${SLUG}/chat`);

  const empty = page.getByTestId('chat-empty');
  await expect(empty).toContainText(ru('chat.emptyTitle'));
  const group = page.getByRole('group', { name: ru('chat.suggest.label') });
  await expect(group).toBeVisible();
  const chips = group.getByRole('button');
  await expect(chips).toHaveText(SUGGESTION_KEYS.map((key) => ru(key)));
  const composer = page.locator('tc-send-message');
  const field = page.getByTestId('chat-field');

  // The empty-state rule: the state, the chips and the composer read as one block at the top of the column.
  expect(await gapBetween(empty, group)).toBeLessThanOrEqual(32);
  expect(await gapBetween(group, composer)).toBeLessThanOrEqual(16);
  expect(await gapBetween(group, composer)).toBeGreaterThanOrEqual(0);
  await expectAccessible(page, 'Chat, empty thread with suggestions');

  // Tab order: the chips, then the composer they fill.
  await chips.last().focus();
  await page.keyboard.press('Tab');
  await expect(field).toBeFocused();

  // A chip fills the composer, focuses it with the caret at the end, and sends nothing.
  const text = ru('chat.suggest.blockers');
  await group.getByRole('button', { name: text }).click();
  await expect(field).toHaveValue(text);
  await expect(field).toBeFocused();
  expect(await field.evaluate((element: HTMLTextAreaElement) => element.selectionStart)).toBe(text.length);
  expect(await field.evaluate((element: HTMLTextAreaElement) => element.selectionEnd)).toBe(text.length);
  await expect(page.getByTestId('chat-messages').locator('tc-chat-message')).toHaveCount(0);
  expect(posts).toEqual([]);
  await expectAccessible(page, 'Chat, a suggestion in the composer');

  // The text is the persisted chat draft: it is still there after a reload, and still unsent.
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('tc.person.state.v1') ?? ''))
    .toContain(text);
  await page.reload();
  await expect(page.getByTestId('chat-field')).toHaveValue(text);
  await expect(page.getByTestId('chat-empty')).toBeVisible();
  expect(posts).toEqual([]);
});

test('a chip never becomes a draft by itself: a second chip replaces its text, and editing it turns the chips off (#1544)', async ({
  page,
  stack,
}) => {
  await seed(stack, ['geeera/team-console']);
  const posts = chatPosts(page);
  await page.goto(`/p/${SLUG}/chat`);

  const group = page.getByRole('group', { name: ru('chat.suggest.label') });
  const chips = group.getByRole('button');
  await expect(chips).toHaveCount(SUGGESTION_KEYS.length);
  const field = page.getByTestId('chat-field');

  // A chip's own text leaves every chip active, and a second chip replaces it outright.
  await group.getByRole('button', { name: ru('chat.suggest.status') }).click();
  await expect(field).toHaveValue(ru('chat.suggest.status'));
  for (const key of SUGGESTION_KEYS) {
    await expect(group.getByRole('button', { name: ru(key) })).toBeEnabled();
  }
  await group.getByRole('button', { name: ru('chat.suggest.blockers') }).click();
  await expect(field).toHaveValue(ru('chat.suggest.blockers'));
  for (const key of SUGGESTION_KEYS) {
    await expect(group.getByRole('button', { name: ru(key) })).toBeEnabled();
  }
  await expectAccessible(page, 'Chat, a second chip replaced the first');

  // Editing that text by hand makes it the owner's draft: the chips go off, same as any other typed text.
  await field.press('End');
  await field.pressSequentially(' срочно');
  for (const key of SUGGESTION_KEYS) {
    await expect(group.getByRole('button', { name: ru(key) })).toBeDisabled();
  }
  await expect(page.getByTestId('chat-suggestions-off')).toBeVisible();
  expect(posts).toEqual([]);
});

test("a chip never replaces the owner's own draft: the chips are off while the field holds text, on again once cleared", async ({
  page,
  stack,
}) => {
  await seed(stack, ['geeera/team-console']);
  const posts = chatPosts(page);
  await page.goto(`/p/${SLUG}/chat`);

  const group = page.getByRole('group', { name: ru('chat.suggest.label') });
  const chips = group.getByRole('button');
  await expect(chips).toHaveCount(SUGGESTION_KEYS.length);
  const field = page.getByTestId('chat-field');
  const composer = page.locator('tc-send-message');
  // The page's enter motion first: the measure is of the layout at rest.
  await page.waitForFunction(() =>
    document.getAnimations().every((animation) => animation.playState !== 'running'),
  );
  const before = await composer.boundingBox();

  const draft = 'Мой черновик';
  await field.fill(draft);
  // Off, still in place and named, now with the reason too (#1536): the chips neither disappear nor shrink.
  for (const key of SUGGESTION_KEYS) {
    const chip = group.getByRole('button', { name: ru(key) });
    await expect(chip).toBeDisabled();
    await expect(chip).toHaveAttribute('aria-describedby', 'chat-suggestions-off');
  }
  const hint = page.getByTestId('chat-suggestions-off');
  await expect(hint).toHaveAttribute('id', 'chat-suggestions-off');
  await expect(hint).toHaveText(ru('chat.suggest.off'));
  // The reason takes its own line, so the composer settles lower than before the draft was typed.
  expect((await composer.boundingBox())?.y ?? 0).toBeGreaterThan(before?.y ?? 0);
  await expectAccessible(page, 'Chat, suggestions off over a draft');

  // A tap on an off chip changes nothing and sends nothing.
  await chips.first().click({ force: true });
  await expect(field).toHaveValue(draft);
  await expect(page.getByTestId('chat-messages').locator('tc-chat-message')).toHaveCount(0);
  expect(posts).toEqual([]);

  await field.fill('');
  await expect(chips).toHaveCount(SUGGESTION_KEYS.length);
  for (const key of SUGGESTION_KEYS) {
    await expect(group.getByRole('button', { name: ru(key) })).toBeEnabled();
  }
  await chips.first().click();
  await expect(field).toHaveValue(ru('chat.suggest.status'));
  expect(posts).toEqual([]);
});

test('a thread with messages shows no suggestions and keeps its composer at the bottom of the screen', async ({
  page,
  stack,
}, testInfo) => {
  await seed(stack, ['geeera/team-console']);
  await localD1(
    testInfo.workerIndex,
    `INSERT INTO chat_messages (id, account_id, project_slug, author_kind, author_user_id, job_id, body, client_key, created_at) VALUES ('01M6YSNJ000000000000000001', (SELECT account_id FROM projects WHERE slug = '${SLUG}'), '${SLUG}', 'owner', NULL, NULL, 'Что нового?', NULL, '2026-11-30T08:00:00.000Z')`,
  );
  await page.goto(`/p/${SLUG}/chat`);

  await expect(page.getByTestId('chat-messages').locator('tc-chat-message')).toHaveCount(1);
  await expect(page.getByTestId('chat-empty')).toHaveCount(0);
  await expect(page.getByTestId('chat-suggestions')).toHaveCount(0);
  // #1518: a short thread sits on the composer, which stays at the bottom of the screen.
  const composer = await page.locator('tc-send-message').boundingBox();
  const viewport = page.viewportSize();
  expect(composer).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect((composer?.y ?? 0) + (composer?.height ?? 0)).toBeGreaterThan((viewport?.height ?? 0) * 0.75);
  await expectAccessible(page, 'Chat, a thread with one message');
});
