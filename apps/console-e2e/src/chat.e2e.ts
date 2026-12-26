import type { APIRequestContext, Locator, Page } from '@playwright/test';
import type { ChatActionDto, ChatPageDto, ChatSendDto, ClaimResponse } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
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

test('send: queued, then the PM types and its reply appears without a reload; a double tap sends once', async ({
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
    await expect(field).toHaveAttribute('placeholder', ru('chat.composer.placeholder', { name }));
    await expectAccessible(page, 'Chat, empty thread');

    // 1. A double tap on Send: one request, one row (the composer is off while the first is on its way).
    await field.fill('Что нового в спринте?');
    await page.getByTestId('chat-send').dblclick();
    await expect(messages(page)).toHaveCount(1);
    await expect(messages(page).first()).toHaveAttribute('data-state', 'sent');
    await expect(messages(page).first()).toHaveAttribute('data-author', 'owner');
    await expect(field).toHaveValue('');
    await expect(wake(page)).toHaveAttribute('data-wake', 'queued');
    await expect(wake(page)).toHaveText(ru('jobs.state.queued'));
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
    await pollNow(page);
    await expect(page.getByTestId('chat-typing')).toContainText(ru('chat.typing'));
    await expect(wake(page)).toHaveAttribute('data-wake', 'typing');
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
): Promise<{ api: APIRequestContext; runner: E2eRunner }> {
  await seed(stack, ['geeera/team-console']);
  await switchToConsoleTracker(workerIndex, SLUG, 'TC');
  const api = await apiClient(stack);
  const runner = await enrolRunner(api, SLUG);
  expect(await claimStatus(api, runner)).toBe(204);
  return { api, runner };
}

/** The owner says `ownerBody`; the runner's chat job proposes `action` citing it, with `reply` carrying the card. */
async function propose(
  api: APIRequestContext,
  runner: E2eRunner,
  ownerBody: string,
  action: Record<string, unknown>,
): Promise<Proposal> {
  const sent = await api.post(CHAT, { data: { body: ownerBody, clientKey: `owner-${crypto.randomUUID()}` } });
  expect(sent.status(), await sent.text()).toBe(201);
  const message = ((await sent.json()) as ChatSendDto).message;
  const claim = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
  expect(claim.job.kind).toBe('chat');
  const posted = await api.post(`${CHAT}/actions`, {
    data: {
      ...action,
      authorisedBy: message.id,
      clientKey: `${claim.job.id}:a1`,
      reply: 'Сделать так? Ответьте на карточке.',
    },
    headers: { Authorization: `Bearer ${claim.jobToken}`, 'X-Runner-Jwt': runnerJwt(runner) },
  });
  expect(posted.status(), await posted.text()).toBe(201);
  const stored = (await posted.json()) as ChatActionDto;
  expect(stored.state).toBe('proposed');
  await asRunner(api, runner, `/jobs/${claim.job.id}/finish`, { result: 'finished', summary: 'proposed' });
  return { action: stored, runner };
}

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
async function expectUncovered(button: ReturnType<Page['locator']>): Promise<void> {
  await expect(button).toBeInViewport();
  const hit = await button.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return top !== null && element.contains(top);
  });
  expect(hit, 'the element at the button’s centre is the button').toBe(true);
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
