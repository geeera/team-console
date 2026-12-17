import type { Page } from '@playwright/test';
import type { ChatPageDto, ClaimResponse } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { asRunner, claimStatus, enrolRunner, runnerJwt } from './support/runner';
import { apiClient, seed } from './support/stack';
import { localD1 } from './support/tracker-seed';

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
