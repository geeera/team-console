import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { apiClient, seed } from './support/stack';
import { createItem, switchToConsoleTracker } from './support/tracker-seed';

/**
 * Files on tasks and comments (#1555): attach, send, see and open them again, against the real api with a local bucket.
 * Stage and production have no bucket yet, so the last test starts the api as they run: no trace of files there.
 */

const SLUG = 'team-console';
const PLACE = 'GPS 50.4501 30.5234';

interface PickedFile {
  readonly name: string;
  readonly mimeType: string;
  readonly buffer: Buffer;
}

/** A photo as a phone saves it: a real JPEG drawn by the browser, with an EXIF block that says where it was taken. */
async function photoWithPlace(page: Page, name: string, colour: string): Promise<PickedFile> {
  const base64 = await page.evaluate((fill) => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 200;
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('no 2d context');
    context.fillStyle = fill;
    context.fillRect(0, 0, 320, 200);
    return canvas.toDataURL('image/jpeg').split(',')[1] ?? '';
  }, colour);
  const jpeg = Buffer.from(base64, 'base64');
  const data = Buffer.concat([Buffer.from('Exif\0\0'), Buffer.from(PLACE)]);
  const head = Buffer.from([0xff, 0xe1, 0, data.length + 2]);
  return {
    name,
    mimeType: 'image/jpeg',
    buffer: Buffer.concat([jpeg.subarray(0, 2), head, data, jpeg.subarray(2)]),
  };
}

const notes: PickedFile = { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Plain notes') };

/** Through the paperclip, as a person does: the press opens the browser's own file dialog. */
async function attach(page: Page, scope: Locator, ...files: PickedFile[]): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await scope.getByRole('button', { name: ru('attachments.attach') }).click();
  await (await chooser).setFiles([...files]);
}

/** The picture has really loaded, not only its element. */
async function expectDrawn(image: Locator): Promise<void> {
  await expect
    .poll(() => image.evaluate((element) => (element instanceof HTMLImageElement ? element.naturalWidth : 0)))
    .toBeGreaterThan(0);
}

test.describe('with a file store', () => {
  let api: APIRequestContext;

  test.beforeAll(async ({ stack }, testInfo) => {
    requireLocalStack(stack);
    await seed(stack, ['geeera/team-console'], { files: true });
    await switchToConsoleTracker(testInfo.workerIndex, SLUG, 'TC');
    api = await apiClient(stack);
  });

  test.afterAll(async () => {
    await api?.dispose();
  });

  test('files a task with a photo and a note, and opens the photo from the task', async ({ page }) => {
    await page.goto(`/p/${SLUG}/board`);
    await page.getByTestId('new-task-open').click();
    const sheet = page.getByRole('dialog', { name: new RegExp(ru('quickTask.title')) });
    await sheet.getByTestId('quick-task-title').fill('The header jumps');
    await attach(page, sheet, await photoWithPlace(page, 'photo.jpg', 'teal'), notes);
    const rows = sheet.getByTestId('attach-row');
    await expect(rows).toHaveCount(2);
    await expect(sheet.locator('[data-testid="attach-row"][data-state="ready"]')).toHaveCount(2);
    await expectDrawn(rows.first().locator('img'));
    await expectAccessible(page, 'new task form with files');
    await sheet.getByTestId('quick-task-create').click();
    await sheet.getByTestId('quick-task-open').click();

    const files = page.getByTestId('task-files');
    const tile = files.getByRole('button', { name: ru('attachments.file.open', { name: 'photo.jpg' }) });
    await expectDrawn(tile.locator('img'));
    const src = (await tile.locator('img').getAttribute('src')) ?? '';
    const stored = await (await api.get(src)).body();
    expect(stored.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    expect(stored.includes(PLACE)).toBe(false);
    const download = page.waitForEvent('download');
    await files
      .getByRole('link', { name: ru('attachments.file.downloadAria', { name: 'notes.txt' }) })
      .click();
    expect((await download).suggestedFilename()).toBe('notes.txt');
    await expectAccessible(page, 'task with files');

    await tile.click();
    const viewer = page.getByRole('dialog', { name: 'photo.jpg' });
    await expectDrawn(viewer.getByTestId('attachment-image'));
    await expect(viewer.getByTestId('attachment-next')).toHaveCount(0);
    await viewer.getByTestId('attachment-zoom').click();
    await expect(viewer.getByRole('region', { name: ru('attachments.viewer.stage') })).toBeVisible();
    await expectAccessible(page, 'attachment viewer');
    await page.keyboard.press('Escape');
    await expect(viewer).toBeHidden();
    await expect(tile).toBeFocused();
  });

  test('sends a photo alone in the chat, then a word with a file, which is no command', async ({ page }) => {
    await page.goto(`/p/${SLUG}/chat`);
    const composer = page.locator('tc-send-message');
    await attach(page, composer, await photoWithPlace(page, 'chat.jpg', 'navy'), notes);
    await expect(composer.locator('[data-testid="attach-row"][data-state="ready"]')).toHaveCount(2);
    await expectAccessible(page, 'chat composer with files');
    await composer.getByTestId('chat-send').click();

    const sent = page.getByTestId('chat-messages').locator('tc-chat-message');
    await expect(sent).toHaveCount(1);
    await expect(sent.first()).toHaveAttribute('data-state', 'sent');
    await expect(composer.getByTestId('attach-row')).toHaveCount(0);
    await expect(sent.first()).not.toContainText('[files]');
    const tile = sent
      .first()
      .getByRole('button', { name: ru('attachments.file.open', { name: 'chat.jpg' }) });
    await expectDrawn(tile.locator('img'));
    await tile.click();
    await expectDrawn(page.getByRole('dialog', { name: 'chat.jpg' }).getByTestId('attachment-image'));
    await page.keyboard.press('Escape');
    await expect(tile).toBeFocused();

    await attach(page, composer, await photoWithPlace(page, 'pause.jpg', 'olive'));
    await composer.getByTestId('chat-field').fill('пауза');
    await expect(composer.getByTestId('chat-files-note')).toHaveText(ru('chat.composer.filesNote'));
    await composer.getByTestId('chat-send').click();
    await expect(sent).toHaveCount(2);
    await expect(sent.last()).toHaveAttribute('data-state', 'sent');
    await expect(sent.last().getByTestId('attachment-tile')).toHaveCount(1);
    await expect(sent.last().getByTestId('chat-command-with-files')).toHaveText(
      ru('chat.command.withFiles.team.pause'),
    );
    await expect(page.locator('tc-chat-action-card')).toHaveCount(0);
    await expectAccessible(page, 'chat with files');
    await page.reload();
    await expect(sent.last().getByTestId('chat-command-with-files')).toBeVisible();
  });

  test('shows a refused file in the composer, and keeps the end of the chat in view under many files', async ({
    page,
  }) => {
    await page.goto(`/p/${SLUG}/chat`);
    const composer = page.locator('tc-send-message');
    const row = (state: string): Locator =>
      composer.locator(`[data-testid="attach-row"][data-state="${state}"]`);
    const photos = await Promise.all(
      ['navy', 'teal', 'olive'].map((colour) => photoWithPlace(page, `${colour}.jpg`, colour)),
    );
    await attach(page, composer, ...photos, notes);
    await expect(row('ready')).toHaveCount(4);
    // An empty file is refused; on the phone its row stands past the edge until the list scrolls to it.
    await attach(page, composer, { ...notes, name: 'empty.txt', buffer: Buffer.alloc(0) });
    await expect(row('failed')).toBeInViewport({ ratio: 0.9 });
    await composer.getByTestId('chat-send').click();
    await expect(composer.getByTestId('attach-notice')).toHaveText(ru('attachments.blocked'));
    await expect(page.locator('tc-chat-message')).toHaveCount(0);
    await row('failed').getByTestId('attach-remove').click();

    // Long enough that the message with its files does not fit the screen.
    await composer.getByTestId('chat-field').fill('Line\n'.repeat(20));
    await composer.getByTestId('chat-send').click();
    const sent = page.getByTestId('chat-messages').locator('tc-chat-message').last();
    await expect(sent).toHaveAttribute('data-state', 'sent');
    await expect(sent.getByTestId('attachment-tile')).toHaveCount(3);
    const isEndClear = (): Promise<boolean> =>
      page.evaluate(() => {
        const end = document.querySelector('.thread__end')?.getBoundingClientRect().bottom;
        const box = document.querySelector('.thread__composer')?.getBoundingClientRect().top;
        return end !== undefined && box !== undefined && end <= box;
      });
    await expect.poll(isEndClear).toBe(true);
    await page.reload();
    await expect(sent.getByTestId('attachment-tile')).toHaveCount(3);
    await expect.poll(isEndClear).toBe(true);

    // The turn's line comes under the rows after the chat has opened at its end: the end stays in view all the same.
    let release = (): void => undefined;
    const late = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/chat/status', async (route) => {
      await late;
      await route.continue();
    });
    await page.reload();
    await expect(sent.getByTestId('attachment-tile')).toHaveCount(3);
    await expect.poll(isEndClear).toBe(true);
    const line = page.locator('tc-chat-wake');
    const before = (await line.boundingBox())?.height ?? 0;
    release();
    await expect.poll(async () => (await line.boundingBox())?.height ?? 0).toBeGreaterThan(before);
    await expect.poll(isEndClear).toBe(true);
  });

  test('sends files alone as a comment, turns through them, and lets the owner delete one', async ({
    page,
  }) => {
    const number = await createItem(api, SLUG, { title: 'With comments' });
    await page.goto(`/p/${SLUG}/t/${String(number)}`);
    const box = page.locator('tc-item-comment');
    await attach(
      page,
      box,
      await photoWithPlace(page, 'before.jpg', 'maroon'),
      await photoWithPlace(page, 'after.jpg', 'green'),
      notes,
    );
    // Pressed at once: the comment goes by itself when the uploads are done.
    await box.getByTestId('comment-send').click();
    const history = page.getByTestId('task-history');
    await expect(history.getByTestId('attachment-tile')).toHaveCount(2);
    // In the order they were attached, whichever upload was done first.
    await expect(history.getByTestId('attachment-tile').first().locator('img')).toHaveAttribute(
      'alt',
      'before.jpg',
    );
    await expect(box.getByTestId('attach-row')).toHaveCount(0);
    await expect(box.getByTestId('comment-field')).toBeFocused();
    await expect(history).not.toContainText('[files]');

    await history.getByTestId('attachment-tile').first().click();
    await expect(page.getByRole('dialog', { name: 'before.jpg' })).toBeVisible();
    await page.keyboard.press('ArrowRight');
    const viewer = page.getByRole('dialog', { name: 'after.jpg' });
    await expectDrawn(viewer.getByTestId('attachment-image'));
    await viewer.getByTestId('attachment-remove').click();
    const confirm = page.getByRole('alertdialog', { name: ru('attachments.remove.title') });
    // The focus goes back to its opener in every engine: Safari does not focus a pressed button by itself.
    await confirm.getByRole('button', { name: ru('attachments.remove.cancel') }).click();
    await expect(viewer.getByTestId('attachment-remove')).toBeFocused();
    await viewer.getByTestId('attachment-remove').click();
    await expect(confirm).toContainText(ru('attachments.remove.message'));
    await confirm.getByRole('button', { name: ru('attachments.remove.ok') }).click();
    await expect(page.getByRole('dialog', { name: 'before.jpg' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(history.getByTestId('attachment-tile').first()).toBeFocused();
    await expect(history.getByTestId('attachment-gone')).toContainText(ru('attachments.file.deleted'));

    // The same after a reload: the server says it, not only this page.
    await page.reload();
    await expect(history.getByTestId('attachment-gone')).toContainText('after.jpg');
    await expect(history.getByTestId('attachment-tile')).toHaveCount(1);

    // The last picture deleted in the viewer closes it, and the line that says so has the focus.
    await history.getByTestId('attachment-tile').click();
    await page.getByTestId('attachment-remove').click();
    await confirm.getByRole('button', { name: ru('attachments.remove.ok') }).click();
    await expect(history.getByTestId('attachment-tile')).toHaveCount(0);
    await expect(history.locator('[data-file]').filter({ hasText: 'before.jpg' })).toBeFocused();
  });
});

test('shows no trace of files where they are off', async ({ page, stack }, testInfo) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console']);
  await switchToConsoleTracker(testInfo.workerIndex, SLUG, 'TC');
  const api = await apiClient(stack);
  const number = await createItem(api, SLUG, { title: 'As before' });
  const limits = await api.get(`/api/v1/projects/${SLUG}/attachments/limits`);
  expect(await limits.json()).toEqual({ enabled: false });
  await api.dispose();
  const asked = page.waitForResponse((response) => response.url().endsWith('/attachments/limits'));
  await page.goto(`/p/${SLUG}/t/${String(number)}`);
  await asked;
  await page.getByTestId('comment-field').fill('Only words');
  await expect(page.getByTestId('attach-button')).toHaveCount(0);
  await page.getByTestId('comment-send').click();
  await expect(page.getByTestId('task-history')).toContainText('Only words');
});
