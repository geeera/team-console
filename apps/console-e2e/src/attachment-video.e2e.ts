import { isAttachmentListDto, type AttachmentDto } from '@shared/contracts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { apiClient, seed } from './support/stack';
import { createItem, switchToConsoleTracker } from './support/tracker-seed';

/**
 * A video's key frames (#1555, ADR 0016 decision 8), made by the real browser under the console's own CSP. The clip is
 * three seconds of a browser's own recording, red and then blue, which states no length: the hardest file to walk.
 */

const SLUG = 'team-console';
const CLIP = 'clip.webm';
const clipBytes = (): Buffer => readFileSync(join(__dirname, 'assets', CLIP));
/** The head of an MP4 and nothing to play after it. */
const UNPLAYABLE = Buffer.concat([
  Buffer.from([0, 0, 0, 24]),
  Buffer.from('ftypisom\0\0\0\0isommp42'),
  Buffer.alloc(2000, 7),
]);

/** Every draw of a video onto a canvas: its place, whether the browser had a picture, and the pixel it left. */
function recordDraws(): void {
  const draws: string[] = [];
  Reflect.set(globalThis, 'videoDraws', draws);
  const context = CanvasRenderingContext2D.prototype;
  const draw: unknown = Reflect.get(context, 'drawImage');
  Reflect.set(context, 'drawImage', function (this: CanvasRenderingContext2D, ...args: unknown[]) {
    Reflect.apply(draw as () => void, this, args);
    const [source] = args;
    if (source instanceof HTMLVideoElement) {
      const pixel = Array.from(this.getImageData(5, 5, 1, 1).data).join(' ');
      draws.push(`${source.currentTime.toFixed(2)} s, ready ${String(source.readyState)}: ${pixel}`);
    }
  });
}

test('gives the team the pictures of a video, and says when there are none', async ({
  page,
  stack,
}, info) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console'], { files: true });
  await switchToConsoleTracker(info.workerIndex, SLUG, 'TC');
  const api = await apiClient(stack);
  const number = await createItem(api, SLUG, { title: 'With a recording' });
  await page.addInitScript(recordDraws);
  await page.goto(`/p/${SLUG}/t/${String(number)}`);
  const box = page.locator('tc-item-comment');
  const attach = async (name: string, mimeType: string, buffer: Buffer): Promise<void> => {
    const chooser = page.waitForEvent('filechooser');
    await box.getByRole('button', { name: ru('attachments.attach') }).click();
    await (await chooser).setFiles([{ name, mimeType, buffer }]);
  };

  await attach(CLIP, 'video/webm', clipBytes());
  await expect(box.locator('[data-testid="attach-row"][data-state="ready"]')).toHaveCount(1);
  // In every message below, so a run's log alone tells what the browser drew and how often it was asked.
  const draws = `draws: ${JSON.stringify(await page.evaluate(() => Reflect.get(globalThis, 'videoDraws')))}`;
  await expect(box.getByTestId('attach-frames-missing'), draws).toHaveCount(0);
  await expect(box.getByTestId('attach-video-hint')).toHaveText(ru('attachments.video.hint'));
  await expectAccessible(page, 'comment with a video');
  await box.getByTestId('comment-send').click();

  const history = page.getByTestId('task-history');
  const poster = history.getByTestId('attachment-poster');
  await expect
    .poll(() => poster.evaluate((image) => (image instanceof HTMLImageElement ? image.naturalWidth : 0)))
    .toBe(320);
  const list: unknown = await (
    await api.get(`/api/v1/projects/${SLUG}/items/${String(number)}/attachments`)
  ).json();
  if (!isAttachmentListDto(list)) {
    throw new Error('not a list of files');
  }
  const frames = list.attachments[0]?.frames ?? [];
  expect(frames.length, draws).toBeGreaterThanOrEqual(5);
  expect(frames.length).toBeLessThanOrEqual(7);
  expect(frames.every((frame) => frame.state === 'ready' && frame.mediaType === 'image/jpeg')).toBe(true);
  const times = frames.map((frame) => frame.frameMs ?? -1);
  expect(times).toEqual([...times].sort((a, b) => a - b));

  // The pictures are of their own moments, not one picture many times.
  const colourOf = (frame: AttachmentDto | undefined): Promise<number[]> =>
    page.evaluate(
      async (src) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        const context = document.createElement('canvas').getContext('2d');
        context?.drawImage(image, 0, 0);
        return Array.from(context?.getImageData(5, 5, 1, 1).data ?? []);
      },
      `/api/v1/projects/${SLUG}/attachments/${frame?.id ?? ''}/content`,
    );
  const colours: string[] = [];
  for (const frame of frames) {
    const [red = 0, , blue = 0] = await colourOf(frame);
    colours.push(
      red > blue + 50 ? 'red' : blue > red + 50 ? 'blue' : `neither: ${String(red)}, ${String(blue)}`,
    );
  }
  // Red until the middle, then blue, and no empty picture among them.
  expect([...new Set(colours)], `${colours.join('; ')}; ${draws}`).toEqual(['red', 'blue']);

  await history.getByTestId('attachment-tile').click();
  const video = page.getByRole('dialog', { name: CLIP }).getByTestId('attachment-video');
  await expect(video).toHaveAttribute('poster', /\/content\?ngsw-bypass=1$/);
  await expectAccessible(page, 'video viewer');
  await page.keyboard.press('Escape');

  // Stored as a video, and no frame can come of it: the message goes all the same.
  await attach('broken.mp4', 'video/mp4', UNPLAYABLE);
  await expect(box.getByTestId('attach-frames-missing')).toHaveText(ru('attachments.row.noFrames'));
  await expect(box.getByTestId('attach-video-hint')).toHaveText(ru('attachments.video.unseen'));
  await box.getByTestId('comment-send').click();
  await expect(history.getByTestId('attachment-tile')).toHaveCount(2);
  await api.dispose();
});
