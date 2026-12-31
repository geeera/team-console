import type { APIRequestContext, Locator, Page } from '@playwright/test';
import type { ChatActionDto, ChatPageDto, ChatSendDto, ClaimResponse } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { settled } from './support/motion';
import { asRunner, claimStatus, enrolRunner, runnerJwt, type E2eRunner } from './support/runner';
import { apiClient, seed } from './support/stack';
import { createItem, localD1, patchItem, switchToConsoleTracker } from './support/tracker-seed';

/**
 * The PM chat end to end (#17, ADR 0011): the owner writes to the project's PM and the thread says what is happening
 * — queued, typing, then the reply, which arrives without a reload; a double tap stores one row; older pages load
 * when the top of the thread comes into view, without losing the place. The PM's side is a real runner (enrolled
 * through the owner's one-time code, its own Ed25519 key) claiming the `chat` job and replying with its job token
 * over the runner's HTTP API — no plugin skill is involved.
 */

const SLUG = 'team-console';
const CHAT = `/api/v1/projects/${SLUG}/chat`;

/** The status poll runs on a 10 s cadence; a `visibilitychange` to visible reads it at once (`pollWhileVisible`). */
async function pollNow(page: Page): Promise<void> {
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
}

const messages = (page: Page) => page.getByTestId('chat-messages').locator('tc-chat-message');
const wake = (page: Page) => page.locator('tc-chat-wake');
/** The thread's one polite region (#1644): what a screen reader was last told. */
const announced = (page: Page) => page.getByTestId('chat-announce');

/** The seconds the working line shows now; NaN while it shows none. */
async function elapsedSeconds(page: Page): Promise<number> {
  const text = (await page.getByTestId('chat-elapsed').textContent()) ?? '';
  const match = /(?:(\d+) мин )?(\d+) с/.exec(text);
  return match === null ? Number.NaN : Number(match[1] ?? 0) * 60 + Number(match[2]);
}

/** Holds the owner's next send for `ms`, so the row on its way can be looked at; the send itself is untouched. */
async function holdNextSend(page: Page, ms: number): Promise<void> {
  await page.route(
    `**${CHAT}`,
    async (route) => {
      if (route.request().method() !== 'POST') {
        await route.fallback();
        return;
      }
      await new Promise((done) => setTimeout(done, ms));
      await route.fallback();
    },
    { times: 1 },
  );
}

const animationOf = (locator: Locator): Promise<string> =>
  locator.evaluate((element) => getComputedStyle(element).animationName);

/** Crockford's base32, the ULID alphabet; a seeded row's id is a fixed prefix plus its index, so ids ascend. */
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const seededIdOf = (index: number): string =>
  `01M6YSNJ0000000000000000${CROCKFORD[Math.floor(index / 32)] ?? '0'}${CROCKFORD[index % 32] ?? '0'}`;

async function displayNameOf(stack: Parameters<typeof apiClient>[0]): Promise<string> {
  const api = await apiClient(stack);
  try {
    const response = await api.get('/api/v1/projects');
    expect(response.status(), await response.text()).toBe(200);
    const projects = (await response.json()) as { slug: string; displayName: string }[];
    return projects.find((project) => project.slug === SLUG)?.displayName ?? SLUG;
  } finally {
    await api.dispose();
  }
}

test.beforeEach(({ stack }) => {
  requireLocalStack(stack);
});

test('send: the row rises, queued, then the PM works with the seconds counting and its reply appears without a reload; a double tap sends once', async ({
  page,
  stack,
}) => {
  test.setTimeout(90_000);
  await seed(stack, ['geeera/team-console']);
  const api = await apiClient(stack);
  try {
    const runner = await enrolRunner(api, SLUG);
    // One poll with nothing queued makes the runner ready, so the queued line says «В очереди», not «runner offline».
    expect(await claimStatus(api, runner)).toBe(204);

    const name = await displayNameOf(stack);
    await page.goto(`/p/${SLUG}/chat`);
    await expect(page.getByTestId('chat-empty')).toContainText(ru('chat.emptyTitle'));
    await expect(page.getByTestId('chat-empty')).toContainText(ru('chat.emptyHint'));
    const field = page.getByTestId('chat-field');
    // #1649: the phone's hint leaves out the project's name, which may be any length; a wider screen names it.
    await expect(field).toHaveAttribute(
      'placeholder',
      test.info().project.name === 'desktop'
        ? ru('chat.composer.placeholder', { name })
        : ru('chat.composer.placeholderShort'),
    );
    await expectAccessible(page, 'Chat, empty thread');

    // 1. A double tap on Send: one request, one row (the composer is off while the first is on its way). The row on
    // its way rises into place (#1644: 18 px over --dur-slow), and a screen reader hears that it is being sent.
    await field.fill('Что нового в спринте?');
    await holdNextSend(page, 1_500);
    await page.getByTestId('chat-send').dblclick();
    const onItsWay = page.getByTestId('chat-pending');
    await expect(onItsWay).toHaveCount(1);
    expect(await animationOf(onItsWay)).toBe('m-rise');
    await expect(announced(page)).toHaveText(ru('chat.live.sending'));
    await expect(messages(page)).toHaveCount(1);
    await expect(messages(page).first()).toHaveAttribute('data-state', 'sent');
    await expect(messages(page).first()).toHaveAttribute('data-author', 'owner');
    await expect(field).toHaveValue('');
    await expect(wake(page)).toHaveAttribute('data-wake', 'queued');
    // The queue says what happens next, not only «В очереди» (#1611), and is told once.
    await expect(wake(page)).toHaveText(ru('chat.turn.queued'));
    // The composer has said «sent»; the queue right after it is not said again.
    await expect(announced(page)).toHaveText(ru('chat.live.sending'));
    const stored = await api.get(CHAT);
    expect(stored.status(), await stored.text()).toBe(200);
    expect(((await stored.json()) as ChatPageDto).messages).toHaveLength(1);
    await expectAccessible(page, 'Chat, one message queued');

    // 2. The runner claims the chat job and starts: the typing indicator.
    const claim = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
    expect(claim.job.kind).toBe('chat');
    await asRunner(api, runner, `/jobs/${claim.job.id}/events`, {
      events: [{ level: 'info', kind: 'started', payload: { skill: 'pm-chat' } }],
    });
    const turnLine = page.getByTestId('chat-turn');
    const queuedLine = await turnLine.elementHandle();
    await pollNow(page);
    await expect(page.getByTestId('chat-typing')).toHaveText(ru('chat.turn.working'));
    await expect(wake(page)).toHaveAttribute('data-wake', 'typing');
    // One line changes its words (the same element), and only the dot of real work breathes.
    expect(await turnLine.evaluate((line, before) => line === before, queuedLine)).toBe(true);
    expect(await animationOf(turnLine.locator('tc-live-dot'))).toMatch(/tc-live-dot$/);
    await expect(page.locator('tc-chat-wake tc-spinner')).toHaveCount(0);
    await expect(announced(page)).toHaveText(ru('chat.live.working'));
    // The seconds count, from when this page saw the turn start; the announcement does not follow them.
    const first = await elapsedSeconds(page);
    expect(first).toBeGreaterThanOrEqual(0);
    await expect.poll(() => elapsedSeconds(page), { timeout: 5_000 }).toBeGreaterThan(first);
    await expect(announced(page)).toHaveText(ru('chat.live.working'));
    await expectAccessible(page, 'Chat, the PM is typing');

    // 3. The job replies with its token (ADR 0011 decision 1) and finishes; the reply arrives without a reload.
    const reply = await api.post(`${CHAT}/replies`, {
      data: { body: '**Всё по плану.** Демо в пятницу.', clientKey: `${claim.job.id}:1` },
      headers: { Authorization: `Bearer ${claim.jobToken}`, 'X-Runner-Jwt': runnerJwt(runner) },
    });
    expect(reply.status(), await reply.text()).toBe(201);
    await asRunner(api, runner, `/jobs/${claim.job.id}/finish`, { result: 'finished', summary: 'replied' });
    await pollNow(page);
    await expect(messages(page)).toHaveCount(2);
    await expect(messages(page).last()).toHaveAttribute('data-author', 'pm');
    await expect(messages(page).last().locator('strong')).toHaveText('Всё по плану.');
    await expect(wake(page)).toHaveAttribute('data-wake', 'none');
    // The line gives way to the answer, which rises into place under a reader at the end; no «Новый ответ».
    await expect(page.locator('[data-message-id]').last()).toHaveClass(/\bm-rise\b/);
    await expect(page.locator('[data-message-id]').last()).toBeInViewport();
    await expect(announced(page)).toHaveText(ru('chat.live.answered'));
    await expect(page.getByTestId('chat-new-reply')).toHaveCount(0);
    await expectAccessible(page, 'Chat, the PM replied');
  } finally {
    await api.dispose();
  }
});

test('a thread of two pages opens at its newest message and loads the older page at the top, keeping the place', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(60_000);
  await seed(stack, ['geeera/team-console']);
  // 60 stored owner rows (the send route allows 20 a minute): straight into the worker's local D1, ids ascending.
  const rows = Array.from({ length: 60 }, (_, index) => {
    const minute = String(index).padStart(2, '0');
    return `('${seededIdOf(index)}', (SELECT account_id FROM projects WHERE slug = '${SLUG}'), '${SLUG}', 'owner', NULL, NULL, 'Message ${String(index + 1)}', NULL, '2026-11-30T08:${minute}:00.000Z')`;
  });
  await localD1(
    testInfo.workerIndex,
    `INSERT INTO chat_messages (id, account_id, project_slug, author_kind, author_user_id, job_id, body, client_key, created_at) VALUES ${rows.join(', ')}`,
  );

  await page.goto(`/p/${SLUG}/chat`);
  await expect(messages(page)).toHaveCount(50);
  await expect(messages(page).first().getByTestId('chat-body')).toHaveText('Message 11');
  // Newest at the bottom on open.
  await expect(messages(page).last().getByTestId('chat-body')).toHaveText('Message 60');
  await expect(messages(page).last()).toBeInViewport();
  const older = page.getByTestId('chat-older');
  await expect(older).toHaveAttribute('data-older', 'idle');

  // Scrolling to the top brings the older page in front, in order, without duplicates, and keeps the row in place.
  const anchor = page.locator(`[data-message-id="${seededIdOf(10)}"]`);
  await expect(anchor.getByTestId('chat-body')).toHaveText('Message 11');
  await older.scrollIntoViewIfNeeded();
  await expect(messages(page)).toHaveCount(60);
  await expect(older).toHaveCount(0);
  await expect(messages(page).first().getByTestId('chat-body')).toHaveText('Message 1');
  await expect(anchor.getByTestId('chat-body')).toHaveText('Message 11');
  await expect(anchor).toBeInViewport();
  const bodies = await messages(page).getByTestId('chat-body').allTextContents();
  expect(bodies).toEqual(Array.from({ length: 60 }, (_, index) => `Message ${String(index + 1)}`));
  await expectAccessible(page, 'Chat, two pages');
});

/** A ready runner on a fresh project; the owner's API client is the caller's to dispose. */
async function readyChat(
  stack: Parameters<typeof apiClient>[0],
): Promise<{ api: APIRequestContext; runner: E2eRunner }> {
  await seed(stack, ['geeera/team-console']);
  const api = await apiClient(stack);
  const runner = await enrolRunner(api, SLUG);
  expect(await claimStatus(api, runner)).toBe(204);
  return { api, runner };
}

/** The runner claims the waiting chat job and says it started. */
async function startTurn(api: APIRequestContext, runner: E2eRunner): Promise<ClaimResponse> {
  const claim = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
  expect(claim.job.kind).toBe('chat');
  await asRunner(api, runner, `/jobs/${claim.job.id}/events`, {
    events: [{ level: 'info', kind: 'started', payload: { skill: 'pm-chat' } }],
  });
  return claim;
}

/** The started turn replies with `body` and finishes. */
async function replyAs(
  api: APIRequestContext,
  runner: E2eRunner,
  claim: ClaimResponse,
  body: string,
): Promise<void> {
  const reply = await api.post(`${CHAT}/replies`, {
    data: { body, clientKey: `${claim.job.id}:1` },
    headers: { Authorization: `Bearer ${claim.jobToken}`, 'X-Runner-Jwt': runnerJwt(runner) },
  });
  expect(reply.status(), await reply.text()).toBe(201);
  await asRunner(api, runner, `/jobs/${claim.job.id}/finish`, { result: 'finished', summary: 'replied' });
}

test('a turn that fails says what failed with «Повторить», without shaking; Retry queues it again (#1644)', async ({
  page,
  stack,
}) => {
  test.setTimeout(90_000);
  const { api, runner } = await readyChat(stack);
  try {
    await page.goto(`/p/${SLUG}/chat`);
    await page.getByTestId('chat-field').fill('Соберите, пожалуйста, итоги недели.');
    await page.getByTestId('chat-send').click();
    await expect(wake(page)).toHaveAttribute('data-wake', 'queued');

    const claim = await startTurn(api, runner);
    await pollNow(page);
    await expect(wake(page)).toHaveAttribute('data-wake', 'typing');
    await asRunner(api, runner, `/jobs/${claim.job.id}/finish`, { result: 'failed', summary: 'no reply' });
    await pollNow(page);

    const failed = page.getByTestId('chat-no-answer');
    await expect(failed).toContainText(ru('chat.noAnswer'));
    const retry = failed.getByRole('button', { name: ru('ui.error.retry') });
    await expect(retry).toBeVisible();
    // It fades in like any line; nothing slides or shakes it.
    expect(await animationOf(failed)).toBe('m-fade');
    expect(await failed.evaluate((line) => getComputedStyle(line).transform)).toBe('none');
    await expect(announced(page)).toHaveText(ru('chat.live.failed'));
    await expectAccessible(page, 'Chat, the PM did not answer');

    await retry.click();
    await expect(wake(page)).toHaveAttribute('data-wake', 'queued');
    await expect(page.getByTestId('chat-queued')).toHaveText(ru('chat.turn.queued'));
    await expect(announced(page)).toHaveText(ru('chat.live.queued'));
  } finally {
    await api.dispose();
  }
});

/** A thread longer than any window: 40 earlier owner rows, then a question that wakes the PM; opened at its end. */
async function longThreadAsked(page: Page, api: APIRequestContext, workerIndex: number): Promise<void> {
  const rows = Array.from({ length: 40 }, (_, index) => {
    const minute = String(index).padStart(2, '0');
    return `('${seededIdOf(index)}', (SELECT account_id FROM projects WHERE slug = '${SLUG}'), '${SLUG}', 'owner', NULL, NULL, 'Заметка ${String(index + 1)}', NULL, '2026-11-30T08:${minute}:00.000Z')`;
  });
  await localD1(
    workerIndex,
    `INSERT INTO chat_messages (id, account_id, project_slug, author_kind, author_user_id, job_id, body, client_key, created_at) VALUES ${rows.join(', ')}`,
  );
  const asked = await api.post(CHAT, {
    data: { body: 'Что с демо?', clientKey: `owner-${crypto.randomUUID()}` },
  });
  expect(asked.status(), await asked.text()).toBe(201);
  await page.goto(`/p/${SLUG}/chat`);
  await expect(messages(page)).toHaveCount(41);
  await expect(messages(page).last()).toBeInViewport();
}

test('a reader scrolled up by less than the composer band is not moved by a reply; «Новый ответ» shows (#1644)', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(90_000);
  const { api, runner } = await readyChat(stack);
  try {
    await longThreadAsked(page, api, testInfo.workerIndex);
    // The PM is already working, so the wake line keeps its height until the reply.
    const claim = await startTurn(api, runner);
    await pollNow(page);
    await expect(wake(page)).toHaveAttribute('data-wake', 'typing');
    await settled(page);
    // Up by a little less than the composer band: the end is still inside the window, but under the composer.
    const band = (await page.locator('.thread__composer').boundingBox())?.height ?? 0;
    expect(band).toBeGreaterThan(0);
    const thread = await page.getByTestId('chat-messages').boundingBox();
    await page.mouse.move((thread?.x ?? 0) + 20, (thread?.y ?? 0) + (thread?.height ?? 0) / 2);
    await page.mouse.wheel(0, -Math.round(band - 8));
    // A wheel scrolls smoothly: measure once it has come to rest, and only with the end under the composer.
    const restingY = (): Promise<number> => page.evaluate(() => scrollY);
    let resting = -1;
    await expect
      .poll(async () => {
        const was = resting;
        resting = await restingY();
        return resting === was;
      })
      .toBe(true);
    const endBox = await page.locator('.thread__end').boundingBox();
    const bandBox = await page.locator('.thread__composer').boundingBox();
    expect(endBox?.y ?? 0, 'the end is under the composer').toBeGreaterThan(bandBox?.y ?? 0);
    await settled(page);
    // The newest row before the reply, by place: `last()` would move on to the reply.
    const last = page.locator('[data-message-id]').nth(40);
    const before = await last.boundingBox();

    await replyAs(api, runner, claim, 'Демо в пятницу, по плану.');
    await pollNow(page);
    await expect(messages(page)).toHaveCount(42);
    await settled(page);
    const after = await last.boundingBox();
    expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0)), 'the last row read stays put').toBeLessThan(2);
    await expect(page.getByRole('button', { name: ru('chat.newReply') })).toBeVisible();
  } finally {
    await api.dispose();
  }
});

test('a reply while the owner reads above moves nothing; «Новый ответ» brings them to its first line (#1644)', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(120_000);
  const { api, runner } = await readyChat(stack);
  try {
    await longThreadAsked(page, api, testInfo.workerIndex);

    // The owner scrolls up to read an earlier row.
    const reading = page.locator(`[data-message-id="${seededIdOf(15)}"]`);
    await reading.evaluate((row) => row.scrollIntoView({ block: 'center' }));
    await expect(reading).toBeInViewport();
    await settled(page);
    const before = await reading.boundingBox();

    const paragraph = 'Демо остаётся в пятницу, всё по плану; ниже — подробности по каждой задаче спринта.';
    const claim = await startTurn(api, runner);
    await replyAs(api, runner, claim, Array.from({ length: 12 }, () => paragraph).join('\n\n'));
    await pollNow(page);
    await expect(messages(page)).toHaveCount(42);

    // Nothing the owner reads moved: a reply is tens of pixels tall, so a pixel of rounding is not a move.
    await settled(page);
    const after = await reading.boundingBox();
    const moved = Math.abs((after?.y ?? 0) - (before?.y ?? 0));
    expect(moved, 'the row being read stays put').toBeLessThan(2);

    // «Новый ответ» is a real button above the composer, in view and uncovered, and covers neither the text being
    // read nor the field (nor, on the phone, the tab bar under the composer).
    const fresh = page.getByRole('button', { name: ru('chat.newReply') });
    await expect(fresh).toBeVisible();
    await expectUncovered(fresh);
    const freshBox = await fresh.boundingBox();
    const fieldBox = await page.getByTestId('chat-field').boundingBox();
    const readingBox = await reading.boundingBox();
    expect((freshBox?.y ?? 0) + (freshBox?.height ?? 0), 'above the field').toBeLessThanOrEqual(
      fieldBox?.y ?? 0,
    );
    const overlapsReading =
      (freshBox?.y ?? 0) < (readingBox?.y ?? 0) + (readingBox?.height ?? 0) &&
      (readingBox?.y ?? 0) < (freshBox?.y ?? 0) + (freshBox?.height ?? 0);
    expect(overlapsReading, 'the button does not lie over the row being read').toBe(false);
    expect(await fresh.evaluate((button) => button.closest('.thread__composer') !== null)).toBe(true);
    await expect(announced(page)).toHaveText(ru('chat.live.newReply'));
    await expectAccessible(page, 'Chat, a new reply below');

    // The owner goes down on their own: once the reply shows above the composer, the button goes.
    const reply = page.locator('[data-message-id]').last();
    await reply.evaluate((row) => row.scrollIntoView({ block: 'center' }));
    await expect(fresh).toHaveCount(0);

    // A second reply while reading above again; this time the button takes them there.
    await reading.evaluate((row) => row.scrollIntoView({ block: 'center' }));
    const again = await api.post(CHAT, {
      data: { body: 'А что с оплатой?', clientKey: `owner-${crypto.randomUUID()}` },
    });
    expect(again.status(), await again.text()).toBe(201);
    const second = await startTurn(api, runner);
    await replyAs(api, runner, second, Array.from({ length: 12 }, () => paragraph).join('\n\n'));
    await pollNow(page);
    await expect(messages(page)).toHaveCount(44);
    await expect(fresh).toBeVisible();
    await fresh.click();
    await expect(fresh).toHaveCount(0);
    const newest = page.locator('[data-message-id]').last();
    // Its first line is on screen, near the top and clear of the phone's top bar, and focus is on it.
    await expect(newest).toBeFocused();
    const landed = await newest.evaluate((row) => {
      const rect = row.getBoundingClientRect();
      const x = rect.left + Math.min(40, rect.width / 2);
      const hit = document.elementFromPoint(x, rect.top + 12);
      return { top: rect.top, height: window.innerHeight, firstLineShown: hit !== null && row.contains(hit) };
    });
    expect(landed.top).toBeGreaterThanOrEqual(0);
    expect(landed.top, 'the reply starts in the upper half').toBeLessThan(landed.height / 2);
    expect(landed.firstLineShown, 'nothing lies over the reply’s first line').toBe(true);
    await expectAccessible(page, 'Chat, at the new reply');
  } finally {
    await api.dispose();
  }
});

test.describe('reduced motion (#1644)', () => {
  test('the system’s setting: nothing moves, every state is in words, the seconds still count', async ({
    page,
    stack,
  }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const { api, runner } = await readyChat(stack);
    try {
      await page.goto(`/p/${SLUG}/chat`);
      await page.getByTestId('chat-field').fill('Как идёт спринт?');
      await holdNextSend(page, 1_500);
      await page.getByTestId('chat-send').click();
      await expect(page.getByTestId('chat-pending')).toHaveCount(1);
      expect(await animationOf(page.getByTestId('chat-pending'))).toBe('none');
      await expect(page.getByTestId('chat-queued')).toHaveText(ru('chat.turn.queued'));
      expect(await animationOf(page.getByTestId('chat-queued'))).toBe('none');

      await startTurn(api, runner);
      await pollNow(page);
      await expect(page.getByTestId('chat-typing')).toHaveText(ru('chat.turn.working'));
      expect(await animationOf(page.locator('tc-chat-wake tc-live-dot'))).toBe('none');
      expect(await animationOf(page.getByTestId('chat-typing'))).toBe('none');
      const first = await elapsedSeconds(page);
      await expect.poll(() => elapsedSeconds(page), { timeout: 5_000 }).toBeGreaterThan(first);
      await expect(announced(page)).toHaveText(ru('chat.live.working'));
    } finally {
      await api.dispose();
    }
  });

  test('the app’s own setting stops the chat’s motion without the system’s', async ({ page, stack }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const { api, runner } = await readyChat(stack);
    try {
      await page.goto(`/p/${SLUG}/chat`);
      await page.evaluate(() => document.documentElement.setAttribute('data-motion', 'reduce'));
      await page.getByTestId('chat-field').fill('Что в работе?');
      await holdNextSend(page, 1_500);
      await page.getByTestId('chat-send').click();
      await expect(page.getByTestId('chat-pending')).toHaveCount(1);
      expect(await animationOf(page.getByTestId('chat-pending'))).toBe('none');
      await expect(wake(page)).toHaveAttribute('data-wake', 'queued');
      await startTurn(api, runner);
      await pollNow(page);
      await expect(page.getByTestId('chat-typing')).toHaveText(ru('chat.turn.working'));
      expect(await animationOf(page.locator('tc-chat-wake tc-live-dot'))).toBe('none');
    } finally {
      await api.dispose();
    }
  });
});

/**
 * Chat action cards (#1553 slice 2b, ADR 0011 d.8–11). A real runner claims the `chat` job the owner's message woke
 * and posts a real `POST …/chat/actions` proposal with its job token, citing that message; the console shows the card
 * under the PM's reply and the owner answers it by tap, by «да» with the chip, or not at all.
 */
const cards = (page: Page) => page.getByTestId('chat-action');

/** A card ignores «Да»/«Нет» until it has held still (`CHAT_CARD_TAP_GUARD_MS`): a tap waits for that, not a sleep. */
async function expectArmed(card: Locator): Promise<void> {
  await expect(card.locator('xpath=..')).toHaveAttribute('data-armed', 'true');
}

interface Proposal {
  readonly action: ChatActionDto;
  readonly runner: E2eRunner;
}

/** A console-tracker project with a ready runner; the owner's API client is the caller's to dispose. */
async function trackerChat(
  stack: Parameters<typeof apiClient>[0],
  workerIndex: number,
  options: { readonly files?: boolean } = {},
): Promise<{ api: APIRequestContext; runner: E2eRunner }> {
  await seed(stack, ['geeera/team-console'], options);
  await switchToConsoleTracker(workerIndex, SLUG, 'TC');
  const api = await apiClient(stack);
  const runner = await enrolRunner(api, SLUG);
  expect(await claimStatus(api, runner)).toBe(204);
  return { api, runner };
}

/** The owner says `ownerBody`; the runner's chat job proposes `action` citing it, with its `reply` carrying the card. */
async function propose(
  api: APIRequestContext,
  runner: E2eRunner,
  ownerBody: string,
  action: Record<string, unknown>,
): Promise<Proposal> {
  const sent = await api.post(CHAT, { data: { body: ownerBody, clientKey: `owner-${crypto.randomUUID()}` } });
  expect(sent.status(), await sent.text()).toBe(201);
  return await proposeFor(api, runner, ((await sent.json()) as ChatSendDto).message.id, action);
}

/** The same for a message already sent. */
async function proposeFor(
  api: APIRequestContext,
  runner: E2eRunner,
  messageId: string,
  action: Record<string, unknown>,
): Promise<Proposal> {
  const claim = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
  expect(claim.job.kind).toBe('chat');
  const posted = await api.post(`${CHAT}/actions`, {
    data: {
      ...action,
      authorisedBy: messageId,
      clientKey: `${claim.job.id}:a1`,
      reply: action['reply'] ?? 'Сделать так? Ответьте на карточке.',
    },
    headers: { Authorization: `Bearer ${claim.jobToken}`, 'X-Runner-Jwt': runnerJwt(runner) },
  });
  expect(posted.status(), await posted.text()).toBe(201);
  const stored = (await posted.json()) as ChatActionDto;
  expect(stored.state).toBe('proposed');
  await asRunner(api, runner, `/jobs/${claim.job.id}/finish`, { result: 'finished', summary: 'proposed' });
  return { action: stored, runner };
}

/** One pixel: the smallest file the console takes for a picture. */
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const createTask = (title: string, body = 'Владелец выгружает доску в CSV.') => ({
  kind: 'item.create',
  target: {},
  binding: {},
  text: { title, body },
  change: { kind: 'feature' },
});

/**
 * The button is on screen and nothing lies over its centre: the sticky composer, grown by the chip, must not cover the
 * newest card's answer. Checked as the reader left it, with no scroll of the test's own.
 */
type Box = NonNullable<Awaited<ReturnType<ReturnType<Page['locator']>['boundingBox']>>>;

/** Taps «Нужен ваш ответ» until it goes, and says where it stood for the last tap. */
async function followCue(page: Page): Promise<Box> {
  const cue = page.getByTestId('chat-answer-cue');
  let spot: Box | null = null;
  for (let taps = 0; (await cue.count()) > 0; taps += 1) {
    expect(taps, 'the cue ends at the buttons').toBeLessThan(10);
    spot = await cue.boundingBox();
    await cue.click();
    // The watch reports a frame after the scroll.
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
  }
  if (spot === null) {
    throw new Error('the cue was not there to follow');
  }
  return spot;
}

async function expectClearOf(spot: Box, buttons: readonly ReturnType<Page['locator']>[]): Promise<void> {
  for (const button of buttons) {
    const box = await button.boundingBox();
    const isClear = box !== null && (box.y + box.height <= spot.y || box.y >= spot.y + spot.height);
    expect(
      isClear,
      `the button at ${JSON.stringify(box)} is clear of the cue at ${JSON.stringify(spot)}`,
    ).toBe(true);
  }
}

async function expectUncovered(button: ReturnType<Page['locator']>): Promise<void> {
  await expect(button).toBeInViewport();
  // Names what covers the button, so a failure on CI says where to look (#1649: seen there, not reproduced locally).
  const cover = await button.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    if (top !== null && element.contains(top)) {
      return '';
    }
    const name = (node: Element | null): string =>
      node === null
        ? 'nothing'
        : `${node.tagName.toLowerCase()}.${String(node.className).split(' ')[0] ?? ''}`;
    return `${name(top)} in ${name(top?.parentElement ?? null)}, button at y ${String(Math.round(rect.top))} of ${String(innerHeight)}`;
  });
  expect(cover, 'the element at the button’s centre is the button').toBe('');
}

/**
 * Scrolls to the thread's end as the owner would, with the wheel, and waits for the end to come to rest. A wheel is a
 * gesture: it ends the thread's opening, so a late «settle» can no longer move the page under the finger.
 */
async function wheelToThreadEnd(page: Page): Promise<void> {
  const viewport = page.viewportSize();
  await page.mouse.move((viewport?.width ?? 0) / 2, (viewport?.height ?? 0) / 3);
  await page.mouse.wheel(0, 4000);
  const end = page.locator('.thread__end');
  let was = Number.NaN;
  await expect
    .poll(async () => {
      const previous = was;
      was = (await end.boundingBox())?.y ?? Number.NaN;
      return was === previous;
    })
    .toBe(true);
}

async function itemTitles(api: APIRequestContext): Promise<string[]> {
  const response = await api.get(`/api/v1/projects/${SLUG}/items`);
  expect(response.status(), await response.text()).toBe(200);
  return ((await response.json()) as { items: { title: string }[] }).items.map((item) => item.title);
}

test('a PM proposal: the card names every field, a planted title stays text, and a tap creates the task', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(90_000);
  const { api, runner } = await trackerChat(stack, testInfo.workerIndex);
  try {
    const planted = '<img src=x onerror="window.__pwned=1"> **Экспорт** [ссылка](javascript:alert(1))';
    await propose(api, runner, 'Что думаешь про экспорт доски?', createTask(planted));
    await page.goto(`/p/${SLUG}/chat`);
    const card = cards(page);
    await expect(card).toHaveCount(1);
    await expect(card).toHaveAccessibleName(ru('chat.action.title.create'));
    await expect(card.getByTestId('chat-action-state')).toHaveText(ru('chat.action.state.proposed'));
    await expect(card.getByTestId('chat-action-text').first()).toHaveText(planted);
    await expect(card.locator('img, strong, a[href^="javascript"]')).toHaveCount(0);
    expect(await page.evaluate(() => (window as { __pwned?: number }).__pwned)).toBeUndefined();
    await expect(card.getByRole('definition').nth(1)).toHaveText(ru('board.kind.feature'));
    await expectAccessible(page, 'Chat, a proposal card');

    const yes = card.getByRole('button', { name: ru('chat.action.yes.create') });
    await expectArmed(card);
    await yes.focus();
    await yes.press('Enter');
    await expect(card.getByTestId('chat-action-state')).toHaveText(ru('chat.action.state.executed'));
    await expect(card.getByTestId('chat-action-status')).toBeFocused();
    await expect(card.getByTestId('chat-action-link')).toHaveText(/^TC-\d+$/);
    await expect(card.getByTestId('chat-action-link')).toHaveAttribute('href', /^\/p\/team-console\/t\/\d+$/);
    await expect(card.getByTestId('chat-action-yes')).toHaveCount(0);
    await expect(card.getByTestId('chat-action-no')).toHaveCount(0);
    // The receipt is compact: the fields wait behind one control, which brings them back.
    await expect(card.getByTestId('chat-action-fields')).toHaveCount(0);
    const details = card.getByTestId('chat-action-details');
    await expect(details).toHaveAttribute('aria-expanded', 'false');
    await details.click();
    await expect(card.getByTestId('chat-action-text').first()).toHaveText(planted);
    await expect(details).toHaveAttribute('aria-expanded', 'true');
    // The task link takes the console's accent, never the browser's default link blue.
    expect(
      await card.getByTestId('chat-action-link').evaluate((link) => getComputedStyle(link).color),
    ).not.toBe('rgb(0, 0, 238)');
    expect(await itemTitles(api)).toContain(planted);
    await expectAccessible(page, 'Chat, an executed card');
  } finally {
    await api.dispose();
  }
});

test('«да» with the chip confirms the card it names; a «да» without the chip runs nothing', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(90_000);
  const { api, runner } = await trackerChat(stack, testInfo.workerIndex);
  try {
    await propose(api, runner, 'Нужен экспорт?', createTask('Экспорт доски в CSV'));
    await page.goto(`/p/${SLUG}/chat`);
    const card = cards(page);
    const chip = page.getByTestId('chat-confirm-chip');
    await expect(chip).toContainText(ru('chat.chip.label', { action: ru('chat.chip.do.create') }));
    await expect(chip.getByTestId('chat-confirm-chip-subject')).toHaveText(
      ru('chat.chip.subject', { title: 'Экспорт доски в CSV' }),
    );
    await expect(card.getByTestId('chat-action-chip-mark')).toBeVisible();
    // A reply taller than the window opens at its first line (#1643): the owner scrolls down to the card first.
    await wheelToThreadEnd(page);
    await expectArmed(card);
    await expectUncovered(card.getByRole('button', { name: ru('chat.action.yes.create') }));
    await expectAccessible(page, 'Chat, the confirmation chip');

    // Without the chip a bare «да» is an ordinary message: stored, nothing runs, the card stays open.
    await chip.getByRole('button', { name: ru('chat.chip.remove') }).click();
    await expect(chip).toHaveCount(0);
    await expect(page.getByTestId('chat-field')).toBeFocused();
    await page.getByTestId('chat-field').fill('да');
    await page.getByTestId('chat-send').click();
    await expect(page.getByTestId('chat-field')).toHaveValue('');
    await expect(messages(page).last()).toHaveAttribute('data-author', 'owner');
    await expect(card.getByTestId('chat-action-state')).toHaveText(ru('chat.action.state.proposed'));
    expect(await itemTitles(api)).not.toContain('Экспорт доски в CSV');

    // After the owner's ×, a new proposal gets no chip by itself; the card's own control puts it there, and «Да!»
    // with it runs that card.
    const second = await propose(
      api,
      runner,
      'Тогда заведи как фичу',
      createTask('Экспорт доски в CSV, фича'),
    );
    await pollNow(page);
    await expect(cards(page)).toHaveCount(2);
    await expect(cards(page).first().getByTestId('chat-action-state')).toHaveText(
      ru('chat.action.state.stale'),
    );
    await expect(chip).toHaveCount(0);
    await cards(page).last().getByTestId('chat-action-use-field').click();
    await expect(chip).toHaveCount(1);
    await expect(chip.getByTestId('chat-confirm-chip-subject')).toHaveText(
      ru('chat.chip.subject', { title: 'Экспорт доски в CSV, фича' }),
    );
    await expect(page.getByTestId('chat-field')).toBeFocused();
    await expectUncovered(
      cards(page)
        .last()
        .getByRole('button', { name: ru('chat.action.yes.create') }),
    );
    const sends = page.waitForRequest(
      (request) => request.method() === 'POST' && request.url().endsWith(CHAT),
    );
    await page.getByTestId('chat-field').fill('Да!');
    await page.getByTestId('chat-send').click();
    expect((await sends).postDataJSON()).toMatchObject({ body: 'Да!', confirms: second.action.id });
    const last = cards(page).last();
    await expect(last.getByTestId('chat-action-state')).toHaveText(ru('chat.action.state.executed'));
    await expect(chip).toHaveCount(0);
    expect(await itemTitles(api)).toContain('Экспорт доски в CSV, фича');
  } finally {
    await api.dispose();
  }
});

test('an order sent with a file waits on a card that says why; «да» confirms nothing, the button does (#1555)', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(90_000);
  const { api, runner } = await trackerChat(stack, testInfo.workerIndex, { files: true });
  try {
    await page.goto(`/p/${SLUG}/chat`);
    const composer = page.locator('tc-send-message');
    const chooser = page.waitForEvent('filechooser');
    await composer.getByRole('button', { name: ru('attachments.attach') }).click();
    await (await chooser).setFiles([{ name: 'board.png', mimeType: 'image/png', buffer: PIXEL }]);
    // Without a file these words are an order, done at once.
    await page.getByTestId('chat-field').fill('заведи задачу про экспорт доски');
    await page.getByTestId('chat-send').click();
    await expect(page.getByTestId('chat-field')).toHaveValue('');
    const message = ((await (await api.get(CHAT)).json()) as ChatPageDto).messages.at(-1);
    expect(message?.attachments).toHaveLength(1);
    const body = Array.from({ length: 12 }, (_, index) => `Строка ${String(index + 1)} с картинки.`).join(
      '\n',
    );
    await proposeFor(api, runner, message?.id ?? '', createTask('Экспорт доски', body));
    await pollNow(page);

    const card = cards(page);
    await expect(card.getByTestId('chat-action-files')).toHaveText(ru('chat.action.files.text'));
    // All of the PM's text is there to read, with nothing to unfold.
    await expect(card.getByTestId('chat-action-text').last()).toHaveText(body);
    await expect(card.getByTestId('chat-action-use-field')).toHaveCount(0);
    await expect(page.getByTestId('chat-confirm-chip')).toHaveCount(0);
    await expectAccessible(page, 'Chat, a card proposed after a file');

    await page.getByTestId('chat-field').fill('да');
    await page.getByTestId('chat-send').click();
    await expect(page.getByTestId('chat-field')).toHaveValue('');
    await expect(messages(page).last()).toHaveAttribute('data-author', 'owner');
    await expect(card.getByTestId('chat-action-state')).toHaveText(ru('chat.action.state.proposed'));
    expect(await itemTitles(api)).not.toContain('Экспорт доски');

    const yes = card.getByRole('button', { name: ru('chat.action.yes.create') });
    await expect(yes).toHaveAccessibleDescription(ru('chat.action.files.text'));
    await expectArmed(card);
    await yes.click();
    await expect(card.getByTestId('chat-action-state')).toHaveText(ru('chat.action.state.executed'));
    expect(await itemTitles(api)).toContain('Экспорт доски');
  } finally {
    await api.dispose();
  }
});

test('a card that replaces the chip’s card gets no chip by itself, and «да» then confirms nothing (#1590)', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(90_000);
  const { api, runner } = await trackerChat(stack, testInfo.workerIndex);
  try {
    await propose(api, runner, 'Нужен экспорт?', createTask('Экспорт доски в CSV'));
    await page.goto(`/p/${SLUG}/chat`);
    const chip = page.getByTestId('chat-confirm-chip');
    await expect(chip).toHaveCount(1);
    await expect(page.getByTestId('chat-field')).toHaveValue('');

    // The PM replaces the card with one of the same kind while the field is empty.
    await propose(api, runner, 'Лучше так', createTask('Экспорт доски в XLSX'));
    await pollNow(page);
    await expect(cards(page)).toHaveCount(2);
    await expect(cards(page).first().getByTestId('chat-action-state')).toHaveText(
      ru('chat.action.state.stale'),
    );
    await expect(page.getByTestId('chat-confirm-chip-gone')).toHaveText(ru('chat.chip.gone'));
    await expect(chip).toHaveCount(0);
    await expect(cards(page).last().getByTestId('chat-action-chip-mark')).toHaveCount(0);
    await expect(cards(page).last().getByTestId('chat-action-use-field')).toBeVisible();
    await expectAccessible(page, 'Chat, the chip gone after a replacing card');

    const sends = page.waitForRequest(
      (request) => request.method() === 'POST' && request.url().endsWith(CHAT),
    );
    await page.getByTestId('chat-field').fill('да');
    await page.getByTestId('chat-send').click();
    expect((await sends).postDataJSON()).not.toHaveProperty('confirms');
    await expect(page.getByTestId('chat-field')).toHaveValue('');
    await expect(cards(page).last().getByTestId('chat-action-state')).toHaveText(
      ru('chat.action.state.proposed'),
    );
    const titles = await itemTitles(api);
    expect(titles).not.toContain('Экспорт доски в XLSX');
    expect(titles).not.toContain('Экспорт доски в CSV');
  } finally {
    await api.dispose();
  }
});

test.describe('a waiting card below a tall reply (#1618)', () => {
  // The phone's height where the card falls under the composer once the reply opens at its first line.
  test.use({ viewport: { width: 390, height: 780 } });

  test('«Нужен ваш ответ» shows, takes the owner to the card with «Да» uncovered, and goes; at the end nothing covers the card', async ({
    page,
    stack,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'iphone', 'the phone’s layout, with its top and tab bars');
    test.setTimeout(90_000);
    const { api, runner } = await trackerChat(stack, testInfo.workerIndex);
    try {
      const paragraph =
        'Экспорт нужен для отчёта инвестору; ниже — что войдёт в файл и что останется на доске.';
      await propose(api, runner, 'Нужен экспорт доски?', {
        ...createTask('Экспорт доски в CSV'),
        reply: Array.from({ length: 8 }, () => paragraph).join('\n\n'),
      });
      await page.goto(`/p/${SLUG}/chat`);
      const card = cards(page);
      const yes = card.getByRole('button', { name: ru('chat.action.yes.create') });
      const cue = page.getByRole('button', { name: ru('chat.answerCue') });
      await expect(card).toHaveCount(1);
      // The tall reply opens at its first line (#1643), its card under the composer: the cue says so.
      await expect(cue).toBeVisible();
      await expect(page.getByTestId('chat-new-reply')).toHaveCount(0);
      await expectUncovered(cue);
      expect(await cue.evaluate((button) => button.closest('.thread__composer') !== null)).toBe(true);
      await expectAccessible(page, 'Chat, a waiting card below');

      // At the thread's end the composer covers no part of the card's answer, and no cue is left.
      const scrolledBy = await page.evaluate(() => {
        const before = scrollY;
        scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
        return scrollY - before;
      });
      expect(scrolledBy, 'the end is below where the thread opened').toBeGreaterThan(0);
      await expect(cue).toHaveCount(0);
      await expectUncovered(yes);
      await expectUncovered(card.getByRole('button', { name: ru('chat.action.no') }));

      // Back up past the card, as a reader would: the cue comes back.
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
      await expect(cue).toBeVisible();

      const lastSpot = await followCue(page);
      await expect(cue).toHaveCount(0);
      // A hand that keeps tapping the same spot must not meet an answer there (the tap guard lasts under a second).
      await expectClearOf(lastSpot, [yes, card.getByTestId('chat-action-no')]);
      // Focus is on the card as a whole, never on «Да»; the answer shows above the composer as the reader left it.
      await expect(card).toBeFocused();
      await expect(yes).not.toBeFocused();
      await expectUncovered(yes);
      await expectAccessible(page, 'Chat, at the waiting card');
      await expectArmed(card);
      await yes.click();
      await expect(card.getByTestId('chat-action-state')).toHaveText(ru('chat.action.state.executed'));
      expect(await itemTitles(api)).toContain('Экспорт доски в CSV');
      await expect(cue).toHaveCount(0);
    } finally {
      await api.dispose();
    }
  });

  test('a card taller than the screen is led through from its first line, no text skipped, and focus outlives the cue', async ({
    page,
    stack,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'iphone', 'the phone’s layout, with its top and tab bars');
    test.setTimeout(90_000);
    const { api, runner } = await trackerChat(stack, testInfo.workerIndex);
    try {
      const paragraph = 'Владелец выгружает доску в CSV, чтобы показать план команде вне консоли.';
      const number = await createItem(api, SLUG, {
        title: 'Экспорт доски',
        body: Array.from({ length: 14 }, () => paragraph).join('\n\n'),
        status: 'proposed',
      });
      await proposeDecision(api, runner, 'Что с экспортом?', 'decision.approve', number);
      await page.goto(`/p/${SLUG}/chat`);
      const card = cards(page);
      const yes = card.getByTestId('chat-action-yes');
      const cue = page.getByTestId('chat-answer-cue');
      await card.locator('[aria-expanded="false"]').click();
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
      await expect(cue).toBeVisible();

      /** The part of the card between the top bar and the composer, in pixels from the card's top. */
      const shown = (): Promise<{ from: number; to: number }> =>
        card.evaluate((element) => {
          const top = element.getBoundingClientRect().top;
          const bar = document.querySelector('header')?.getBoundingClientRect().bottom ?? 0;
          const composer =
            document.querySelector('.thread__composer')?.getBoundingClientRect().top ?? innerHeight;
          return { from: Math.max(0, bar - top), to: composer - top };
        });
      let read = Math.max(0, (await shown()).to);
      let jumps = 0;
      while ((await cue.count()) > 0) {
        expect(jumps, 'the cue ends at the buttons').toBeLessThan(10);
        // From the keyboard, as focus stays on the card between jumps and the cue is one press away.
        await cue.press('Enter');
        jumps += 1;
        await expect(card).toBeFocused();
        const now = await shown();
        expect(now.from, `jump ${String(jumps)} starts inside what was read`).toBeLessThanOrEqual(read);
        read = now.to;
        // The watch reports a frame after the scroll.
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        );
      }
      expect(jumps, 'the card did not fit one screen').toBeGreaterThan(1);
      await expectUncovered(yes);
      await expect(yes).not.toBeFocused();

      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
      await expect(cue).toBeVisible();
      await expectClearOf(await followCue(page), [yes, card.getByTestId('chat-action-no')]);

      // Chromium blurs a focused element it removes; the reader still must not fall back to the page's start.
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
      await cue.focus();
      await page.evaluate(() =>
        scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }),
      );
      await expect(cue).toHaveCount(0);
      await expect(card).toBeFocused();
    } finally {
      await api.dispose();
    }
  });
});

test('«Нет» dismisses the card and writes nothing', async ({ page, stack }, testInfo) => {
  test.setTimeout(90_000);
  const { api, runner } = await trackerChat(stack, testInfo.workerIndex);
  try {
    await propose(api, runner, 'Может, задачу на импорт?', createTask('Импорт из CSV'));
    await page.goto(`/p/${SLUG}/chat`);
    const card = cards(page);
    await expectArmed(card);
    await card.getByRole('button', { name: ru('chat.action.no') }).click();
    await expect(card.getByTestId('chat-action-state')).toHaveText(ru('chat.action.state.dismissed'));
    await expect(card.getByTestId('chat-action-status')).toHaveText(ru('chat.action.status.dismissed'));
    await expect(card.getByTestId('chat-action-status')).toBeFocused();
    await expect(page.getByTestId('chat-confirm-chip')).toHaveCount(0);
    expect(await itemTitles(api)).not.toContain('Импорт из CSV');
    await expectAccessible(page, 'Chat, a dismissed card');
  } finally {
    await api.dispose();
  }
});

test('a card the item outran: the tap runs nothing, and the card says it is out of date', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(90_000);
  const { api, runner } = await trackerChat(stack, testInfo.workerIndex);
  try {
    const number = await createItem(api, SLUG, { title: 'Экспорт' });
    const read = await api.get(`/api/v1/projects/${SLUG}/items/${String(number)}`);
    const { version } = (await read.json()) as { version: number };
    await propose(api, runner, `Что с TC-${String(number)}?`, {
      kind: 'item.edit',
      target: { item: number },
      binding: { version },
      text: { title: 'Экспорт доски в CSV' },
    });
    await page.goto(`/p/${SLUG}/chat`);
    const card = cards(page);
    await expect(card.getByTestId('chat-action-title')).toHaveText(
      ru('chat.action.title.edit', { key: `TC-${String(number)}` }),
    );
    // Someone else edits the item meanwhile.
    await patchItem(api, SLUG, number, { title: 'Экспорт, правка владельца' });
    await expectArmed(card);
    await card
      .getByRole('button', { name: ru('chat.action.yes.edit', { key: `TC-${String(number)}` }) })
      .click();
    await expect(card.getByTestId('chat-action-state')).toHaveText(ru('chat.action.state.stale'));
    await expect(card.getByTestId('chat-action-status')).toHaveText(ru('chat.action.status.stale'));
    await expect(card.getByTestId('chat-action-error')).toHaveCount(0);
    await expect(card.getByTestId('chat-action-retry')).toHaveCount(0);
    expect(await itemTitles(api)).toContain('Экспорт, правка владельца');
    await expectAccessible(page, 'Chat, a stale card');
  } finally {
    await api.dispose();
  }
});

/** An open proposal card for `kind` on item `number`, citing the owner's `ownerBody`, bound to the item as it is now. */
async function proposeDecision(
  api: APIRequestContext,
  runner: E2eRunner,
  ownerBody: string,
  kind: 'decision.approve' | 'decision.reject',
  number: number,
): Promise<Proposal> {
  const { version } = await itemOf(api, number);
  return propose(api, runner, ownerBody, {
    kind,
    target: { item: number },
    binding: { version, askId: null, revision: null },
  });
}

/** A tapped decision waits ten seconds; leaving the page sends it at once. */
async function sendHeldNow(page: Page): Promise<void> {
  await expect(page.getByTestId('chat-action-undo')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
}

async function itemOf(
  api: APIRequestContext,
  number: number,
): Promise<{ version: number; status: string | null }> {
  const read = await api.get(`/api/v1/projects/${SLUG}/items/${String(number)}`);
  expect(read.status(), await read.text()).toBe(200);
  return (await read.json()) as { version: number; status: string | null };
}

const TASK_TEXT = 'Владелец выгружает доску в CSV.\n\n<img src=x onerror="window.__pwned=1"> **не разметка**';

test('a decision card shows the whole task, survives a lost connection, and one tap approves it (#1553 slice 4)', async ({
  page,
  context,
  stack,
}, testInfo) => {
  test.setTimeout(90_000);
  const { api, runner } = await trackerChat(stack, testInfo.workerIndex);
  try {
    const number = await createItem(api, SLUG, {
      title: 'Экспорт доски',
      body: TASK_TEXT,
      status: 'proposed',
    });
    const key = `TC-${String(number)}`;
    await proposeDecision(api, runner, `Что с ${key}? Кажется, пора.`, 'decision.approve', number);
    await page.goto(`/p/${SLUG}/chat`);
    const card = cards(page);
    await expect(card).toHaveAccessibleName(ru('chat.action.title.approve', { key }));
    await expect(card.getByTestId('chat-action-text')).toHaveText(['Экспорт доски', TASK_TEXT]);
    await expect(card.locator('img, strong')).toHaveCount(0);
    await expect(card.getByTestId('chat-action-effect')).toHaveText(
      ru('chat.action.decision.effect.release'),
    );
    await expectAccessible(page, 'Chat, a decision card');

    const yes = card.getByRole('button', { name: ru('chat.action.yes.approve', { key }) });
    // A tall reply opens at its first line, so the reader scrolls to the card's answer (#1643).
    await wheelToThreadEnd(page);
    await expectUncovered(yes);
    await expectArmed(card);
    // Taken back: nothing is sent, and the card asks again.
    await yes.click();
    const undo = card.getByTestId('chat-action-undo');
    await expect(undo).toBeFocused();
    await expect(card.getByTestId('chat-action-status')).toHaveText(ru('chat.action.decision.status.held'));
    await expect(page.getByTestId('chat-confirm-chip')).toHaveCount(0);
    await expectAccessible(page, 'Chat, a decision waiting to be sent');
    await undo.press('Enter');
    await expect(yes).toBeFocused();
    await expect(page.getByTestId('chat-confirm-chip')).toHaveCount(1);
    expect((await itemOf(api, number)).status).toBe('proposed');

    await context.setOffline(true);
    // «Нет сети» grows the composer and moves the thread, which holds pointer taps back; a key press never waits.
    await yes.press('Enter');
    await sendHeldNow(page);
    await expect(card.getByTestId('chat-action-error')).toContainText(ru('commands.error.offline'));
    await expectUncovered(card.getByTestId('chat-action-retry'));
    expect((await itemOf(api, number)).status).toBe('proposed');

    await context.setOffline(false);
    await card.getByTestId('chat-action-retry').click();
    await expect(card.getByTestId('chat-action-state')).toHaveText(ru('chat.action.decision.state.approve'));
    await expect(card.getByTestId('chat-action-status')).toBeFocused();
    await expect(card.getByTestId('chat-action-yes')).toHaveCount(0);
    expect((await itemOf(api, number)).status).toBe('approved');
    await expect(card.getByTestId('chat-action-status')).toHaveCSS('outline-style', 'none');
    await expect(page.getByTestId('chat-confirm-chip-gone')).toHaveCount(0);
    await expectAccessible(page, 'Chat, an approved card');
  } finally {
    await api.dispose();
  }
});

test('a reject shows the owner’s reason; «да» decides nothing, its own word does (#1553 slice 4)', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(90_000);
  const { api, runner } = await trackerChat(stack, testInfo.workerIndex);
  try {
    const number = await createItem(api, SLUG, { title: 'Какое хранилище берём?', kind: 'question' });
    const key = `TC-${String(number)}`;
    const reason = 'не в этом квартале, пока не окупится';
    const { action } = await proposeDecision(
      api,
      runner,
      `Отклоняю ${key}: ${reason}`,
      'decision.reject',
      number,
    );
    await page.goto(`/p/${SLUG}/chat`);
    const card = cards(page);
    await expect(card.getByTestId('chat-action-text').last()).toHaveText(reason);
    const word = ru('chat.action.decision.word.reject', { key });
    await expect(page.getByTestId('chat-confirm-chip-hint')).toHaveText(
      ru('chat.chip.decisionHint', { word }),
    );
    await expectUncovered(card.getByRole('button', { name: ru('chat.action.yes.reject', { key }) }));

    const sendOf = async (body: string): Promise<unknown> => {
      const sends = page.waitForRequest(
        (request) => request.method() === 'POST' && request.url().endsWith(CHAT),
      );
      await page.getByTestId('chat-field').fill(body);
      await page.getByTestId('chat-send').click();
      const sent = (await sends).postDataJSON() as unknown;
      await expect(page.getByTestId('chat-field')).toHaveValue('');
      return sent;
    };
    expect(await sendOf('да')).not.toHaveProperty('confirms');
    await expect(card.getByTestId('chat-action-state')).toHaveText(ru('chat.action.state.proposed'));

    expect(await sendOf(word)).toMatchObject({ body: word, confirms: action.id });
    await expect(card.getByTestId('chat-action-state')).toHaveText(ru('chat.action.decision.state.reject'));
    await expect(card.getByTestId('chat-action-status')).toHaveText(
      ru('chat.action.decision.status.executed'),
    );
    const decisions = await api.get(`/api/v1/projects/${SLUG}/items/${String(number)}/decisions`);
    expect(JSON.stringify(await decisions.json())).toContain(reason);

    // The word with no card to name is told so, under the owner's message.
    await sendOf('одобряю');
    await expect(page.getByTestId('chat-command-refused')).toHaveText(
      ru('chat.command.refused.decision-needs-card'),
    );
    await expectAccessible(page, 'Chat, a rejected card and a word without a card');
  } finally {
    await api.dispose();
  }
});

test('with two decisions open a bare word asks for the key, and the word with the key then decides (#1553 slice 4)', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(90_000);
  const { api, runner } = await trackerChat(stack, testInfo.workerIndex);
  try {
    const first = await createItem(api, SLUG, { title: 'Экспорт доски', status: 'proposed' });
    const second = await createItem(api, SLUG, {
      title: 'Импорт задач из других трекеров с сохранением истории, меток и всех вложений',
      status: 'proposed',
    });
    await proposeDecision(api, runner, 'Что с экспортом?', 'decision.approve', first);
    await proposeDecision(api, runner, 'А что с импортом?', 'decision.approve', second);
    await page.goto(`/p/${SLUG}/chat`);
    await expect(cards(page)).toHaveCount(2);
    const chip = page.getByTestId('chat-confirm-chip');
    const word = ru('chat.action.decision.word.approve', { key: `TC-${String(second)}` });
    await expect(page.getByTestId('chat-confirm-chip-hint')).toContainText(word);
    // A long title wraps inside the chip, and the × stays on its line.
    const [label, remove] = await Promise.all([
      chip.locator('tc-chip').boundingBox(),
      page.getByTestId('chat-confirm-chip-remove').boundingBox(),
    ]);
    expect((remove?.x ?? 0) - ((label?.x ?? 0) + (label?.width ?? 0))).toBeGreaterThanOrEqual(0);

    await page.getByTestId('chat-field').fill('одобряю');
    await page.getByTestId('chat-send').click();
    await expect(page.locator('tc-send-message')).toContainText(ru('chat.actionErr.decisionWord'));
    await expect(chip).toBeVisible();
    await expectAccessible(page, 'Chat, a word that needs its key');

    await page.getByTestId('chat-field').fill(word);
    await page.getByTestId('chat-send').click();
    await expect(cards(page).last().getByTestId('chat-action-state')).toHaveText(
      ru('chat.action.decision.state.approve'),
    );
    expect((await itemOf(api, second)).status).toBe('approved');
    expect((await itemOf(api, first)).status).toBe('proposed');
  } finally {
    await api.dispose();
  }
});

test('a task decided elsewhere meanwhile gets no second decision from its card (#1553 slice 4)', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(90_000);
  const { api, runner } = await trackerChat(stack, testInfo.workerIndex);
  try {
    const number = await createItem(api, SLUG, { title: 'Экспорт доски', status: 'proposed' });
    const key = `TC-${String(number)}`;
    await proposeDecision(api, runner, `Что с ${key}?`, 'decision.approve', number);
    await page.goto(`/p/${SLUG}/chat`);
    const card = cards(page);
    await expectArmed(card);
    await patchItem(api, SLUG, number, { status: 'approved' });
    const { version } = await itemOf(api, number);
    await card.getByRole('button', { name: ru('chat.action.yes.approve', { key }) }).click();
    await sendHeldNow(page);
    await expect(card.getByTestId('chat-action-state')).toHaveText(ru('chat.action.state.stale'));
    await expect(card.getByTestId('chat-action-status')).toHaveText(ru('chat.action.decision.status.stale'));
    await expect(card.getByTestId('chat-action-error')).toHaveCount(0);
    expect((await itemOf(api, number)).version).toBe(version);
    await expectAccessible(page, 'Chat, a task decided elsewhere');
  } finally {
    await api.dispose();
  }
});

test('the owner’s command words: «пауза» and «возобнови» run with a receipt and move the space’s banner; «стоп» while idle and «запускай» say why not (#1553 slice 3)', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(90_000);
  const { api } = await trackerChat(stack, testInfo.workerIndex);
  try {
    await page.goto(`/p/${SLUG}/chat`);
    const field = page.getByTestId('chat-field');
    const say = async (body: string): Promise<Locator> => {
      const before = await messages(page).count();
      await field.fill(body);
      await page.getByTestId('chat-send').click();
      await expect(messages(page)).toHaveCount(before + 1);
      const row = messages(page).last();
      await expect(row).toHaveAttribute('data-state', 'sent');
      return row;
    };

    // 1. «пауза» is the whole message: it runs at once, and its receipt sits under it with the run page's link.
    const paused = await say('пауза');
    const receipt = paused.getByTestId('chat-action');
    await expect(receipt.getByTestId('chat-action-title')).toHaveText(ru('chat.action.title.pause'));
    await expect(receipt.getByTestId('chat-action-state')).toHaveText(ru('chat.action.state.executed'));
    await expect(receipt.getByTestId('chat-action-run-link')).toHaveAttribute('href', `/p/${SLUG}/run`);
    await expect(receipt.getByRole('button')).toHaveCount(0);
    const team = await api.get(`/api/v1/projects/${SLUG}/team/status`);
    expect(((await team.json()) as { state: string }).state).toBe('paused-by-owner');
    // The space's banner follows without a reload, and «Доска» shows it too.
    await expect(page.getByTestId('paused-banner')).toBeVisible();
    await expectAccessible(page, 'Chat, a command receipt');
    const shown = await messages(page).count();
    const tabs = page.getByRole('navigation', { name: ru('space.sections') });
    await tabs.getByRole('link', { name: ru('space.board') }).click();
    await expect(page.locator('tc-board-section-page')).toBeVisible();
    await expect(page.getByTestId('paused-banner')).toBeVisible();
    await tabs.getByRole('link', { name: ru('space.chat') }).click();
    await expect(page.getByTestId('chat-thread')).toBeVisible();
    await expect(messages(page)).toHaveCount(shown);

    // 2. «стоп» with no run: nothing runs, one line says why.
    const stop = await say('стоп');
    await expect(stop.getByTestId('chat-command-refused')).toHaveText(ru('chat.command.refused.run-idle'));
    await expect(stop.getByTestId('chat-action')).toHaveCount(0);

    // 3. «запускай»: starting from the chat ships switched off; the line names the board's button.
    const start = await say('запускай');
    await expect(start.getByTestId('chat-command-refused')).toHaveAttribute('data-reason', 'start-off');
    await expect(start.getByTestId('chat-command-refused')).toHaveText(ru('chat.command.refused.start-off'));
    const run = await api.get(`/api/v1/projects/${SLUG}/orchestration`);
    expect(((await run.json()) as { runId: string | null }).runId).toBeNull();
    await expectAccessible(page, 'Chat, a refused command');

    // 4. «возобнови», the board's own word, lifts the owner's pause; the receipt keeps whose pause it was.
    const resumed = await say('возобнови');
    await expect(resumed.getByTestId('chat-action').getByTestId('chat-action-state')).toHaveText(
      ru('chat.action.state.executed'),
    );
    await expect(resumed.getByTestId('chat-action-lifted')).toHaveText(ru('chat.action.lifted.works'));
    await expect(page.getByTestId('paused-banner')).toHaveCount(0);
    await page.reload();
    await expect(messages(page).last().getByTestId('chat-action-lifted')).toHaveText(
      ru('chat.action.lifted.works'),
    );
    const after = await api.get(`/api/v1/projects/${SLUG}/team/status`);
    expect(((await after.json()) as { state: string }).state).not.toBe('paused-by-owner');
  } finally {
    await api.dispose();
  }
});

test('a pause sent from another tab moves this tab’s banner once the chat learns of it, without a reload (#1553 slice 3)', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(120_000);
  const { api } = await trackerChat(stack, testInfo.workerIndex);
  try {
    await page.goto(`/p/${SLUG}/chat`);
    await expect(page.getByTestId('chat-thread')).toBeVisible();
    await expect(page.getByTestId('paused-banner')).toHaveCount(0);
    // Another tab: the owner's «пауза» sent through the API, never through this page.
    const sent = await api.post(CHAT, { data: { body: 'пауза', clientKey: `owner-${crypto.randomUUID()}` } });
    expect(sent.status(), await sent.text()).toBe(201);
    expect(((await sent.json()) as ChatSendDto).action?.state).toBe('executed');
    // The thread's poll brings the receipt (at most the idle cadence), and the banner follows it.
    await expect(messages(page).last().getByTestId('chat-action')).toBeVisible({ timeout: 75_000 });
    await expect(page.getByTestId('paused-banner')).toBeVisible();
    const tabs = page.getByRole('navigation', { name: ru('space.sections') });
    await tabs.getByRole('link', { name: ru('space.board') }).click();
    await expect(page.getByTestId('paused-banner')).toBeVisible();
  } finally {
    await api.dispose();
  }
});
