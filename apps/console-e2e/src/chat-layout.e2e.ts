import type { APIRequestContext, Locator, Page } from '@playwright/test';
import type { ClaimResponse } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { asRunner, claimStatus, enrolRunner, runnerJwt } from './support/runner';
import { apiClient, seed } from './support/stack';

/**
 * The chat uses its space and reads well (#1643, slice 3 of the 1618 redesign): a 68-character column in the middle
 * with rails beside it from the sidebar's width up, one column on the phone; a reply as plain prose on the page, a
 * list of nine links as five rows and «Показать ещё 4», a table in its own box, code that wraps on the phone; a long
 * reply opening at its first line; the rails' failed and offline states beside a conversation that never notices.
 * The reply is a real runner's, written through the job token (ADR 0011), with invented sample text.
 */

const SLUG = 'team-console';
const CHAT = `/api/v1/projects/${SLUG}/chat`;
const QUESTIONS = `**/api/v1/projects/${SLUG}/questions`;

const LINKS = Array.from(
  { length: 9 },
  (_, i) =>
    `- [Заметка ${String(i + 1)}: что читали в ${String(i + 1)}-й день](https://notes.example.org/day-${String(i + 1)}) — одной строкой, о чём страница и зачем она здесь`,
);

const PARAGRAPH =
  'Разработчики закрыли две задачи и открыли один PR; ревью по нему ждёт QA. Доска обновлена, спринт идёт по плану, ' +
  'демо остаётся в пятницу. Ниже — что я читал, таблица прогонов за неделю и команда, которой всё проверяется.';

/** Invented: a heading, prose, nine links with notes, a wide table, a long command. Taller than any test window. */
const REPLY = [
  '### Что изменилось за день',
  '',
  PARAGRAPH,
  '',
  PARAGRAPH,
  '',
  'Что я читал:',
  '',
  ...LINKS,
  '',
  'Прогоны за неделю:',
  '',
  '| День | Прогонов | Готово | Сбоев | Самый долгий шаг | Раннер | Что было в этот день, одной строкой |',
  '| --- | ---: | ---: | ---: | ---: | --- | --- |',
  '| Понедельник | 4 | 4 | 0 | 12 мин | mac-mini | Старт спринта |',
  '| Вторник | 6 | 5 | 1 | 31 мин | mac-mini | Один потерянный lease |',
  '| Среда | 3 | 3 | 0 | 9 мин | actions | — |',
  '',
  'Команда, которой всё проверяется:',
  '',
  '```',
  'npx nx run-many -t lint test build -p console,api --parallel=1 --output-style=static --skip-nx-cache',
  '```',
  '',
  PARAGRAPH,
  '',
  PARAGRAPH,
].join('\n');

const messages = (page: Page) => page.getByTestId('chat-messages').locator('tc-chat-message');

/** The status poll runs on a 10 s cadence; a `visibilitychange` to visible reads it at once (`pollWhileVisible`). */
async function pollNow(page: Page): Promise<void> {
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
}

/** The owner asks, the runner answers with `REPLY`: two rows in the thread. */
async function converse(page: Page, api: APIRequestContext): Promise<void> {
  const runner = await enrolRunner(api, SLUG);
  expect(await claimStatus(api, runner)).toBe(204);
  await page.goto(`/p/${SLUG}/chat`);
  await page.getByTestId('chat-field').fill('Что изменилось за день?');
  await page.getByTestId('chat-send').click();
  await expect(messages(page)).toHaveCount(1);
  const claim = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
  expect(claim.job.kind).toBe('chat');
  const reply = await api.post(`${CHAT}/replies`, {
    data: { body: REPLY, clientKey: `${claim.job.id}:1` },
    headers: { Authorization: `Bearer ${claim.jobToken}`, 'X-Runner-Jwt': runnerJwt(runner) },
  });
  expect(reply.status(), await reply.text()).toBe(201);
  await asRunner(api, runner, `/jobs/${claim.job.id}/finish`, { result: 'finished', summary: 'replied' });
  await pollNow(page);
  await expect(messages(page)).toHaveCount(2);
}

async function boxOf(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error(`not rendered: ${String(locator)}`);
  }
  return box;
}

/** The width of one `ch` where the reply's words are set, so a measure can be checked in characters. */
async function chWidthOf(body: Locator): Promise<number> {
  return body.evaluate((element) => {
    const probe = document.createElement('span');
    probe.textContent = '0';
    probe.style.position = 'absolute';
    probe.style.visibility = 'hidden';
    (element.querySelector('.tc-markdown') ?? element).append(probe);
    const width = probe.getBoundingClientRect().width;
    probe.remove();
    return width;
  });
}

async function expectAccessibleInBothThemes(page: Page, screen: string): Promise<void> {
  await expectAccessible(page, `${screen}, light`);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectAccessible(page, `${screen}, dark`);
  await page.emulateMedia({ colorScheme: 'light' });
}

test.beforeEach(({ stack }) => {
  requireLocalStack(stack);
});

test('a reply is plain prose at 68 characters, nine links become five rows and «Показать ещё 4», and a long reply opens at its first line', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(90_000);
  await seed(stack, ['geeera/team-console']);
  const api = await apiClient(stack);
  try {
    await converse(page, api);
  } finally {
    await api.dispose();
  }
  const isPhone = testInfo.project.name !== 'desktop';

  // Opens at the reply's first line: the thread is read afresh, the newest row is a reply taller than the window.
  await page.reload();
  await expect(messages(page)).toHaveCount(2);
  const reply = messages(page).last();
  await expect(reply).toHaveAttribute('data-author', 'pm');
  await expect(reply.locator('h3')).toHaveText('Что изменилось за день');
  await expect
    .poll(
      () =>
        // Hit-tested, not just inside the window: on the phone the sticky top bar could cover the first line.
        reply.locator('time').evaluate((element) => {
          const { left, top, width, height } = element.getBoundingClientRect();
          const hit = document.elementFromPoint(left + width / 2, top + height / 2);
          return top < 200 && hit !== null && element.contains(hit);
        }),
      { message: 'the reply starts near the top of the window, its first line in view and uncovered' },
    )
    .toBe(true);
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  expect((await boxOf(reply)).height).toBeGreaterThan(viewport?.height ?? 0);
  await expect(page.locator('.thread__end')).not.toBeInViewport();

  // Plain text on the page: the reply draws no bubble; the owner's words sit on a colour. Headings at the reading size.
  const replyBody = reply.getByTestId('chat-body');
  await expect(replyBody).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  const ownerBody = messages(page).first().getByTestId('chat-body');
  expect(await ownerBody.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(
    'rgba(0, 0, 0, 0)',
  );
  const readingSize = await replyBody.evaluate((element) =>
    getComputedStyle(element).getPropertyValue('--fs-md').trim(),
  );
  await expect(reply.locator('h3')).toHaveCSS('font-size', readingSize);

  // At most 68 characters a line: the reply's column is no wider than 68 × the width of a character.
  const ch = await chWidthOf(replyBody);
  expect((await boxOf(replyBody)).width).toBeLessThanOrEqual(68 * ch + 1);

  // Nine links: five rows, then a button that says what it opens, usable by keyboard, focus kept on what it revealed.
  const rows = reply.getByTestId('markdown-links').locator('li');
  await expect(rows).toHaveCount(5);
  await expect(rows.first().locator('a')).toHaveText('Заметка 1: что читали в 1-й день');
  // The rows start at the text's own edge, not at a list's indent.
  expect(Math.abs((await boxOf(rows.first())).x - (await boxOf(replyBody)).x)).toBeLessThan(2);
  await expect(rows.first().locator('a')).toHaveAttribute('href', 'https://notes.example.org/day-1');
  await expect(rows.first().locator('a')).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(rows.first()).toContainText('notes.example.org');
  await expect(rows.first()).toContainText('одной строкой, о чём страница');
  const more = reply.getByTestId('markdown-more-links');
  await expect(more).toHaveText(ru('ui.markdown.showMore', { n: 4 }));
  await expect(more).toHaveAccessibleName(ru('ui.markdown.showMoreLinks.few', { n: 4 }));
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(9);
  await expect(more).toHaveCount(0);
  await expect(rows.nth(5).locator('a')).toBeFocused();

  // A table in its own box, reachable and named, scrolling there; code wraps; nothing pushes the page sideways.
  const table = reply.getByRole('group', { name: ru('ui.markdown.table', { n: 1 }) });
  await expect(table).toHaveAttribute('tabindex', '0');
  await expect(table.locator('table td').first()).toHaveText('Понедельник');
  const pre = reply.locator('pre');
  const overflow = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  expect(overflow.page).toBeLessThanOrEqual(0);
  expect(await table.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  expect(await pre.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  if (isPhone) {
    // One column: no rail on the phone.
    await expect(page.locator('tc-chat-rail-waits, tc-chat-rail-work')).toHaveCount(0);
  }
  await expectAccessibleInBothThemes(page, 'Chat, a long reply');
});

test('at 1440 and 1920 the conversation stands between its rails, which keep their own failed and offline states', async ({
  page,
  stack,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'the desktop widths');
  await seed(stack, ['geeera/team-console']);

  // The questions read fails: the rail says so and offers Retry; the thread beside it is untouched.
  await page.route(QUESTIONS, (route) => route.fulfill({ status: 503, body: '{}' }));
  await page.goto(`/p/${SLUG}/chat`);
  const waits = page.getByRole('complementary', { name: ru('chat.rail.waits.title') });
  const work = page.getByRole('complementary', { name: ru('chat.rail.work.title') });
  await expect(page.getByTestId('chat-rail-waits-error')).toContainText(ru('chat.rail.waits.failed'));
  await expect(page.getByTestId('chat-empty')).toBeVisible();
  await expect(work).toHaveAttribute('data-state', 'ready');
  await expect(work).toContainText(ru('chat.rail.work.empty'));
  await expect(work.getByTestId('chat-rail-work-board')).toHaveAttribute('href', `/p/${SLUG}/board`);
  await expectAccessibleInBothThemes(page, 'Chat at 1440, a rail failed');
  await page.unroute(QUESTIONS);
  await page
    .getByTestId('chat-rail-waits-error')
    .getByRole('button', { name: ru('ui.error.retry') })
    .click();
  await expect(waits).toHaveAttribute('data-state', 'ready');
  // The fixture repository has open questions: the first three, each a link, and the way to all of them.
  await expect(waits.getByTestId('chat-rail-question')).toHaveCount(3);
  await expect(waits.getByTestId('chat-rail-waits-all')).toHaveAttribute('href', `/p/${SLUG}/questions`);
  await expect(waits.getByTestId('chat-rail-waits-all')).toContainText(
    ru('chat.rail.waits.all', { n: '' }).trim(),
  );

  // 1440: one rail at the left, both sections in it, the column beside it; no empty field on either side.
  const thread = page.getByTestId('chat-thread');
  let waitsBox = await boxOf(waits);
  let workBox = await boxOf(work);
  let threadBox = await boxOf(thread);
  expect(waitsBox.x + waitsBox.width).toBeLessThanOrEqual(threadBox.x);
  expect(threadBox.x - (waitsBox.x + waitsBox.width)).toBeLessThanOrEqual(48);
  // A box wider than its words would hide an empty field inside the rail.
  expect(waitsBox.width).toBeLessThanOrEqual(280);
  expect(workBox.y).toBeGreaterThan(waitsBox.y + waitsBox.height);
  expect(Math.abs(workBox.x - waitsBox.x)).toBeLessThan(2);
  const body = await boxOf(page.locator('.space__body'));
  // The rail and the column are centred together: what is left over is shared, neither side takes all of it.
  const left = waitsBox.x - body.x;
  const right = body.x + body.width - (threadBox.x + threadBox.width);
  expect(Math.abs(left - right)).toBeLessThan(2);
  expect(right).toBeLessThan(body.width / 5);
  await expect(page.locator('tc-send-message')).toBeVisible();
  const composer = await boxOf(page.locator('tc-send-message'));
  expect(Math.abs(composer.width - threadBox.width)).toBeLessThan(2);

  // Between the sidebar's width and the first rail's: one column, and no rail that reads unseen.
  await page.setViewportSize({ width: 1000, height: 900 });
  await expect(page.locator('tc-chat-rail-waits, tc-chat-rail-work')).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(waits).toHaveAttribute('data-state', 'ready');
  await expect(work).toHaveAttribute('data-state', 'ready');

  // Offline: both rails say so over what they have; the thread stays as it is.
  await page.context().setOffline(true);
  await expect(page.getByTestId('chat-rail-offline')).toHaveCount(2);
  await expect(page.getByTestId('chat-rail-offline').first()).toHaveText(ru('chat.rail.offline'));
  await expect(page.getByTestId('chat-empty')).toBeVisible();
  await expectAccessibleInBothThemes(page, 'Chat at 1440, offline');
  await page.context().setOffline(false);
  await expect(page.getByTestId('chat-rail-offline')).toHaveCount(0);

  // 1920: a rail on each side of the column, on one line with it.
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect(work).toBeVisible();
  waitsBox = await boxOf(waits);
  workBox = await boxOf(work);
  threadBox = await boxOf(thread);
  expect(waitsBox.x + waitsBox.width).toBeLessThanOrEqual(threadBox.x);
  expect(threadBox.x + threadBox.width).toBeLessThanOrEqual(workBox.x);
  expect(Math.abs(workBox.y - waitsBox.y)).toBeLessThan(2);
  expect(threadBox.x - (waitsBox.x + waitsBox.width)).toBeLessThanOrEqual(48);
  // A box wider than its words would hide an empty field inside the rail.
  expect(waitsBox.width).toBeLessThanOrEqual(280);
  expect(workBox.x - (threadBox.x + threadBox.width)).toBeLessThanOrEqual(48);
  expect(workBox.width).toBeLessThanOrEqual(280);
  const ch = await chWidthOf(thread);
  expect(threadBox.width).toBeLessThanOrEqual(68 * ch + 1);
  await expectAccessibleInBothThemes(page, 'Chat at 1920');
});
