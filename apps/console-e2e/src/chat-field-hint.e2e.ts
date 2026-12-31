import type { Page } from '@playwright/test';
import { expect, requireLocalStack, test } from './support/fixtures';
import { tokenPx } from './support/geometry';
import { copyIn } from './support/i18n';
import { enrolRunner } from './support/runner';
import { apiClient, seed } from './support/stack';
import { localD1, sqlText } from './support/tracker-seed';

/**
 * The chat field's hint (#1649): an empty field is one line high on every size (it was two in ru on a 390 px phone,
 * so a three-message thread made the whole page 4 px taller than the window), and on the phone the hint leaves the
 * project's name out, so it fits one line whatever the name. The thread is three invented messages, written as the
 * console stores them.
 */

const SLUG = 'team-console';
const CHAT_PAGE = `/p/${SLUG}/chat`;
const JOB = '01M6YSNJ0000000000000000HB';

const MESSAGES: readonly (readonly ['owner' | 'pm', string])[] = [
  ['owner', 'Что сейчас мешает демо?'],
  [
    'pm',
    '## Мешают две вещи\n\n1. **Ожидает вашего ответа:** экран входа.\n2. Проверка `lint` упала на сборке.\n\n' +
      '| Задача | Состояние |\n| --- | --- |\n| Экран входа | ждёт вас |\n| Экспорт CSV | в работе |\n\n' +
      '```sh\nnpm run lint\n```\n\nКогда ответите, команда закончит сегодня.',
  ],
  ['owner', 'Хорошо, отвечу сегодня.'],
];

test.beforeAll(async ({ stack }, testInfo) => {
  requireLocalStack(stack);
  await seed(stack, [`geeera/${SLUG}`]);
  const api = await apiClient(stack);
  try {
    await enrolRunner(api, SLUG);
  } finally {
    await api.dispose();
  }
  const account = `(SELECT account_id FROM projects WHERE slug = '${SLUG}')`;
  await localD1(testInfo.workerIndex, `DELETE FROM chat_messages WHERE project_slug = '${SLUG}'`);
  // As a runner leaves a chat job: claimed with a lease, then finished once the reply is written.
  await localD1(
    testInfo.workerIndex,
    `INSERT OR IGNORE INTO jobs (id, account_id, project_slug, kind, role, payload, requested_by, state, runner_id,
       lease_until, token_hash, created_at, started_at)
     VALUES ('${JOB}', ${account}, '${SLUG}', 'chat', 'pm', '{}', 'owner', 'running', (SELECT id FROM runners LIMIT 1),
       '2099-01-01T00:00:00.000Z', '${'a'.repeat(64)}', '2026-12-20T08:00:00.000Z', '2026-12-20T08:00:00.000Z')`,
  );
  const rows = MESSAGES.map(
    ([author, body], n) =>
      `('01M6YSNJ00000000000000H${String(n)}00', ${account}, '${SLUG}', '${author}', NULL, ` +
      `${author === 'pm' ? `'${JOB}'` : 'NULL'}, ${sqlText(body)}, NULL, '2026-12-20T08:0${String(n)}:00.000Z')`,
  );
  await localD1(
    testInfo.workerIndex,
    `INSERT INTO chat_messages (id, account_id, project_slug, author_kind, author_user_id, job_id, body, client_key,
       created_at) VALUES ${rows.join(', ')}`,
  );
  await localD1(
    testInfo.workerIndex,
    `UPDATE jobs SET state = 'finished', lease_until = NULL, finished_at = '2026-12-20T08:03:00.000Z' WHERE id = '${JOB}'`,
  );
});

async function openChat(page: Page, lang: 'ru' | 'uk' | 'en', width: number): Promise<void> {
  await page.addInitScript((language) => localStorage.setItem('tc.lang.v1', language), lang);
  await page.setViewportSize({ width, height: 844 });
  await page.goto(CHAT_PAGE);
  await expect(page.getByTestId('chat-field')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
  await expect(page.locator('[data-message-id]')).toHaveCount(MESSAGES.length);
  await page.evaluate(() => document.fonts.ready);
}

/** The hint's width in the field's own font against the width its text has, and the field's height. */
function fieldOf(page: Page) {
  return page.getByTestId('chat-field').evaluate((field: HTMLTextAreaElement) => {
    const style = getComputedStyle(field);
    const context = document.createElement('canvas').getContext('2d');
    if (context === null) {
      throw new Error('no 2d context');
    }
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const room = field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return {
      hint: field.placeholder,
      hintWidth: context.measureText(field.placeholder).width,
      room,
      height: field.getBoundingClientRect().height,
    };
  });
}

for (const lang of ['ru', 'uk', 'en'] as const) {
  test(`on the phone the hint is whole on one line and an empty field one line high (${lang})`, async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name === 'desktop', 'the phone hint');
    for (const width of [360, 390]) {
      await openChat(page, lang, width);
      const field = await fieldOf(page);
      expect(field.hint, 'the phone hint names no project').toBe(
        copyIn(lang)('chat.composer.placeholderShort'),
      );
      expect(field.hintWidth, `«${field.hint}» at ${String(width)} px`).toBeLessThanOrEqual(field.room);
      expect(field.height, `an empty field at ${String(width)} px`).toBeLessThanOrEqual(
        (await tokenPx(page, '--control-h')) + 0.5,
      );
    }
  });
}

test('an empty field is one line high, and a three-message thread fits the 844 px window (ru)', async ({
  page,
}) => {
  await openChat(page, 'ru', page.viewportSize()?.width ?? 390);
  const field = await fieldOf(page);
  expect(field.height).toBeLessThanOrEqual((await tokenPx(page, '--control-h')) + 0.5);
  // The field still grows with what is typed, and is one line again once emptied.
  await page.getByTestId('chat-field').fill('Первая строка\nвторая строка\nтретья строка');
  expect((await fieldOf(page)).height).toBeGreaterThan(field.height + 1);
  await page.getByTestId('chat-field').fill('');
  expect((await fieldOf(page)).height).toBeLessThanOrEqual(field.height + 0.5);
  if (test.info().project.name !== 'desktop') {
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    expect(height, 'the page at 390 × 844').toBeLessThanOrEqual(844);
  }
});
