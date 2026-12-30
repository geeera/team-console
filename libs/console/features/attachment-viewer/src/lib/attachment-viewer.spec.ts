import { ErrorHandler, Injector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  attachmentFailureOfKind,
  attachmentFixture,
  AttachmentRemoval,
  AttachmentsApi,
} from '@console/entities/attachment';
import { provideConsoleI18n } from '@console/shared/i18n';
import { AttachmentViewer } from './attachment-viewer';

const id = (n: number): string => `01KD00000000000000000000${String(n).padStart(2, '0')}`;
const PHOTO = attachmentFixture({ id: id(1), name: 'photo.jpg' });
const CLIP = attachmentFixture({ id: id(2), name: 'clip.mp4', mediaType: 'video/mp4', kind: 'video' });
const REPORT = attachmentFixture({
  id: id(3),
  name: 'report.pdf',
  mediaType: 'application/pdf',
  kind: 'pdf',
});
const LAST = attachmentFixture({ id: id(4), name: 'last.png', mediaType: 'image/png' });

async function open(start = PHOTO.id, canRemove = false, files = [PHOTO, REPORT, CLIP, LAST]) {
  const probe = vi.fn(async (): Promise<unknown> => ({
    ok: false,
    failure: attachmentFailureOfKind('budget'),
  }));
  const confirm = vi.fn(async () => true);
  const onRemoved = vi.fn();
  const returnFocus = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideConsoleI18n(),
      { provide: AttachmentsApi, useValue: { probe } },
      { provide: AttachmentRemoval, useValue: { confirm } },
      { provide: ErrorHandler, useValue: { handleError: vi.fn() } },
    ],
  });
  const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    TestBed.tick();
  };
  await TestBed.inject(AttachmentViewer).open(
    { slug: 'team-console', files, start, canRemove, onRemoved, returnFocus },
    TestBed.inject(Injector),
  );
  await settle();
  const one = <T extends HTMLElement>(testId: string): T | null =>
    document.querySelector<T>(`[data-testid="${testId}"]`);
  const press = async (testId: string): Promise<void> => {
    one(testId)?.click();
    await settle();
  };
  const key = async (name: string, target: EventTarget = document.body): Promise<void> => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    await settle();
  };
  const drag = async (from: number, to: number, pointerType = 'touch'): Promise<void> => {
    const at = (type: string, x: number): Event =>
      Object.assign(new Event(type, { bubbles: true }), { clientX: x, clientY: 100, pointerType });
    const target = one('attachment-image') ?? one('attachment-stage');
    target?.dispatchEvent(at('pointerdown', from));
    target?.dispatchEvent(at('pointerup', to));
    await settle();
  };
  const title = (): string => document.querySelector('.tc-sheet__title')?.textContent?.trim() ?? '';
  return { one, press, key, drag, title, settle, probe, confirm, onRemoved, returnFocus };
}

describe('AttachmentViewer', () => {
  it('opens on the pressed file and turns through the pictures and videos only', async () => {
    const { one, press, title } = await open();
    expect(title()).toBe('photo.jpg');
    expect(one('attachment-image')?.getAttribute('src')).toBe(
      `/api/v1/projects/team-console/attachments/${PHOTO.id}/content?ngsw-bypass=1`,
    );
    expect(one('attachment-image')?.getAttribute('alt')).toBe('photo.jpg');
    expect(one('attachment-position')?.textContent).toBe('1 из 3');
    expect(one('attachment-prev')?.getAttribute('aria-disabled')).toBe('true');
    await press('attachment-next');
    expect(title()).toBe('clip.mp4');
    expect(one('attachment-image')).toBeNull();
    await press('attachment-next');
    await press('attachment-next');
    expect(one('attachment-position')?.textContent).toBe('3 из 3');
    expect(one('attachment-save')?.getAttribute('download')).toBe('last.png');
  });

  it('reads no byte of a video before it is played, and never starts one', async () => {
    const { one } = await open(CLIP.id);
    const video = one<HTMLVideoElement>('attachment-video');
    expect(video?.getAttribute('preload')).toBe('none');
    expect(video?.hasAttribute('controls')).toBe(true);
    expect(video?.hasAttribute('autoplay')).toBe(false);
    expect(one('attachment-zoom')).toBeNull();
  });

  it('shows a video’s first frame before it is played', async () => {
    const frame = { ...PHOTO, id: id(9) };
    const { one } = await open(CLIP.id, false, [{ ...CLIP, frames: [frame] } as typeof CLIP]);
    expect(one('attachment-video')?.getAttribute('poster')).toBe(
      `/api/v1/projects/team-console/attachments/${frame.id}/content?ngsw-bypass=1`,
    );
  });

  it('turns by the arrow keys, but leaves a video’s own timeline alone', async () => {
    const { one, key, title } = await open();
    await key('ArrowRight');
    expect(title()).toBe('clip.mp4');
    const video = one('attachment-video');
    if (video === null) throw new Error('no video');
    await key('ArrowRight', video);
    expect(title()).toBe('clip.mp4');
    await key('ArrowLeft');
    expect(title()).toBe('photo.jpg');
  });

  it('turns by a swipe and zooms by a tap', async () => {
    const { one, drag, title, settle } = await open(PHOTO.id, false, [PHOTO, LAST]);
    one('attachment-image')?.dispatchEvent(new Event('load'));
    await settle();
    await drag(100, 101);
    expect(one('attachment-zoom')?.getAttribute('aria-pressed')).toBe('true');
    // Zoomed, the same movement scrolls the picture.
    await drag(200, 100);
    expect(title()).toBe('photo.jpg');
    await drag(100, 101);
    await drag(200, 100);
    expect(title()).toBe('last.png');
    await drag(100, 200, 'mouse');
    expect(title()).toBe('last.png');
  });

  it('says why a file did not show', async () => {
    const { one, press, settle, probe } = await open();
    probe.mockResolvedValueOnce({ ok: false, failure: attachmentFailureOfKind('connection') });
    one('attachment-image')?.dispatchEvent(new Event('error'));
    await settle();
    expect(one('attachment-trouble')?.textContent).toContain('Не удалось показать');
    await press('attachment-retry');
    expect(one('attachment-image')?.getAttribute('src')).toContain('attempt=1');
    one('attachment-image')?.dispatchEvent(new Event('error'));
    await settle();
    expect(one('attachment-trouble')?.textContent).toContain('исчерпан дневной лимит');
    expect(one('attachment-retry')).toBeNull();
  });

  it('lets the owner delete the shown file and goes on to the next, closing after the last', async () => {
    const { one, press, title, onRemoved, confirm, returnFocus } = await open(PHOTO.id, true, [PHOTO, LAST]);
    await press('attachment-remove');
    expect(confirm).toHaveBeenCalledWith('team-console', PHOTO, expect.any(HTMLButtonElement));
    expect(onRemoved).toHaveBeenCalledWith(PHOTO.id);
    expect(title()).toBe('last.png');
    expect(returnFocus).not.toHaveBeenCalled();
    await press('attachment-remove');
    expect(one('attachment-stage')).toBeNull();
    expect(returnFocus).toHaveBeenCalledTimes(1);
  });

  it('offers a member no delete', async () => {
    const { one } = await open();
    expect(one('attachment-remove')).toBeNull();
    expect(one('attachment-save')).not.toBeNull();
  });
});
