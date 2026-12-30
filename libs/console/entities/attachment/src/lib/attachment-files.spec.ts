import { TestBed } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import { ConfirmFailure, Menu, Sheet, type ConfirmOptions } from '@console/shared/ui';
import type { AttachmentDto } from '@shared/contracts';
import { attachmentFixture } from './attachment.fixture';
import { attachmentFailureOfKind } from './attachment-failure';
import { AttachmentFiles } from './attachment-files';
import { AttachmentRemoval, deletedByOwner } from './attachment-removal';
import { AttachmentsApi } from './attachments.api';

const id = (n: number): string => `01KD00000000000000000000${String(n).padStart(2, '0')}`;
const picture = (n: number): AttachmentDto =>
  attachmentFixture({ id: id(n), name: `photo-${String(n)}.jpg` });
const REPORT = attachmentFixture({
  id: id(90),
  name: 'report.pdf',
  mediaType: 'application/pdf',
  kind: 'pdf',
});

function setup(files: readonly AttachmentDto[], canRemove = false) {
  const api = {
    probe: vi.fn(async () => ({ ok: false, failure: attachmentFailureOfKind('budget') })),
    remove: vi.fn(async (): Promise<unknown> => ({ ok: true, value: null })),
  };
  const menu = { open: vi.fn(async () => 'remove') };
  const confirm = vi.fn(async (options: ConfirmOptions) => {
    await options.action?.('');
    return true;
  });
  TestBed.configureTestingModule({
    providers: [
      provideConsoleI18n(),
      { provide: AttachmentsApi, useValue: api },
      { provide: Menu, useValue: menu },
      { provide: Sheet, useValue: { confirm } },
    ],
  });
  const fixture = TestBed.createComponent(AttachmentFiles);
  fixture.componentRef.setInput('slug', 'team-console');
  fixture.componentRef.setInput('files', files);
  fixture.componentRef.setInput('canRemove', canRemove);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const all = (testId: string): HTMLElement[] =>
    Array.from(root.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`));
  const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  };
  return { fixture, root, all, api, menu, confirm, settle };
}

describe('AttachmentFiles', () => {
  afterEach(() => document.body.replaceChildren());

  it('shows two rows of pictures and the rest behind «Ещё N», which hands its focus to the first of them', () => {
    const { fixture, root, all } = setup(Array.from({ length: 11 }, (_, n) => picture(n)));
    expect(all('attachment-tile')).toHaveLength(7);
    expect(all('attachment-more')[0]?.textContent?.trim()).toBe('Ещё 4');
    document.body.append(root);
    all('attachment-more')[0]?.focus();
    all('attachment-more')[0]?.click();
    fixture.detectChanges();
    TestBed.tick();
    expect(document.activeElement).toBe(all('attachment-tile')[7]);
    expect(all('attachment-tile')).toHaveLength(11);
    expect(all('attachment-more')).toHaveLength(0);
  });

  it('asks for a picture only near the screen, and never for a video', () => {
    const { all, root } = setup([
      picture(1),
      attachmentFixture({ id: id(2), name: 'clip.mp4', mediaType: 'video/mp4', kind: 'video' }),
    ]);
    const image = root.querySelector('img');
    expect(image?.getAttribute('loading')).toBe('lazy');
    expect(image?.getAttribute('alt')).toBe('photo-1.jpg');
    expect(image?.getAttribute('src')).toBe(
      `/api/v1/projects/team-console/attachments/${id(1)}/content?ngsw-bypass=1`,
    );
    expect(root.querySelector('video')).toBeNull();
    expect(root.querySelectorAll('img')).toHaveLength(1);
    expect(all('attachment-tile')[1]?.getAttribute('aria-label')).toBe('Открыть видео clip.mp4');
  });

  it('shows the first frame that still exists as the face of a video, and a plain tile if it does not load', () => {
    const { fixture, all } = setup([
      {
        ...attachmentFixture({ id: id(2), name: 'clip.mp4', mediaType: 'video/mp4', kind: 'video' }),
        frames: [{ ...picture(3), state: 'deleted' as const }, picture(4)],
      } as AttachmentDto,
    ]);
    const poster = all('attachment-poster')[0];
    expect(poster?.getAttribute('src')).toContain(id(4));
    expect(poster?.getAttribute('loading')).toBe('lazy');
    expect(all('attachment-tile')[0]?.getAttribute('aria-label')).toBe('Открыть видео clip.mp4');
    poster?.dispatchEvent(new Event('error'));
    fixture.detectChanges();
    expect(all('attachment-poster')).toHaveLength(0);
    expect(all('attachment-tile')[0]?.textContent).toContain('clip.mp4');
  });

  it('names the opened file', () => {
    const { fixture, all } = setup([picture(1), picture(2)]);
    const opened: string[] = [];
    fixture.componentInstance.opened.subscribe((file) => opened.push(file.id));
    all('attachment-tile')[1]?.click();
    expect(opened).toEqual([id(2)]);
  });

  it('takes the focus back after the viewer: the tile, or the line of a file deleted there', () => {
    const { fixture, root, all } = setup([picture(1), picture(2)]);
    document.body.append(root);
    let returnFocus: (() => void) | undefined;
    fixture.componentInstance.opened.subscribe((file) => (returnFocus = file.returnFocus));
    // Safari's case: the press leaves the focus where it was.
    all('attachment-tile')[1]?.click();
    returnFocus?.();
    TestBed.tick();
    expect(document.activeElement).toBe(all('attachment-tile')[1]);
    returnFocus?.();
    fixture.componentRef.setInput('files', [picture(1), deletedByOwner(picture(2), new Date(0))]);
    fixture.detectChanges();
    TestBed.tick();
    expect(document.activeElement?.getAttribute('data-file')).toBe(id(2));
    fixture.destroy();
    expect(() => returnFocus?.()).not.toThrow();
  });

  it('downloads any other file from its row, and offers a member no menu', () => {
    const { all } = setup([REPORT]);
    const link = all('attachment-download')[0];
    expect(link?.getAttribute('download')).toBe('report.pdf');
    expect(link?.textContent?.replace(/\s+/g, ' ')).toContain('PDF · 1,2 МБ');
    expect(all('attachment-menu')).toHaveLength(0);
  });

  it('says which files are gone and why, without asking for them', () => {
    const { all, root } = setup([
      { ...picture(1), state: 'deleted', deletedReason: 'expired' },
      { ...REPORT, state: 'deleted', deletedReason: 'owner' },
    ]);
    const text = all('attachment-gone')[0]?.textContent;
    expect(text).toContain('Файл удалён: истёк срок хранения');
    expect(text).toContain('Файл удалён');
    expect(root.querySelector('img, a')).toBeNull();
  });

  it('tries a broken picture again on a press, then says the day’s reads are spent', async () => {
    const { all, root, api, settle } = setup([picture(1)]);
    root.querySelector('img')?.dispatchEvent(new Event('error'));
    await settle();
    expect(api.probe).not.toHaveBeenCalled();
    const failed = all('attachment-tile-failed')[0];
    expect(failed?.textContent).toContain('Не удалось показать');
    failed?.click();
    await settle();
    expect(root.querySelector('img')?.getAttribute('src')).toContain('attempt=1');
    root.querySelector('img')?.dispatchEvent(new Event('error'));
    await settle();
    expect(api.probe).toHaveBeenCalledTimes(1);
    expect(all('attachment-budget')[0]?.textContent).toContain('исчерпан дневной лимит');
    all('attachment-tile-failed')[0]?.click();
    await settle();
    expect(root.querySelector('img')).toBeNull();
  });

  it('deletes a file from its row’s menu once the owner confirmed', async () => {
    const { fixture, all, api, confirm, settle } = setup([REPORT], true);
    const removed: string[] = [];
    fixture.componentInstance.removed.subscribe((file) => removed.push(file));
    all('attachment-menu')[0]?.click();
    await settle();
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({
      title: 'Удалить файл?',
      message: 'Команда больше не сможет его открыть. Восстановить файл нельзя',
      tone: 'danger',
    });
    expect(api.remove).toHaveBeenCalledWith('team-console', REPORT.id);
    expect(removed).toEqual([REPORT.id]);
  });

  it('gives the focus back to the button that asked, whatever the answer', async () => {
    const { root, all, confirm } = setup([REPORT], true);
    document.body.append(root);
    confirm.mockResolvedValueOnce(false);
    const opener = all('attachment-menu')[0] ?? null;
    expect(await TestBed.inject(AttachmentRemoval).confirm('team-console', REPORT, opener)).toBe(false);
    expect(document.activeElement).toBe(opener);
  });

  it('keeps the dialog when the delete failed, and takes "already gone" for done', async () => {
    const { api } = setup([REPORT], true);
    const removal = TestBed.inject(AttachmentRemoval);
    api.remove.mockResolvedValueOnce({ ok: false, failure: attachmentFailureOfKind('connection') });
    await expect(removal.confirm('team-console', REPORT, null)).rejects.toBeInstanceOf(ConfirmFailure);
    api.remove.mockResolvedValueOnce({ ok: false, failure: attachmentFailureOfKind('not-found') });
    expect(await removal.confirm('team-console', REPORT, null)).toBe(true);
    expect(deletedByOwner(REPORT, new Date(0))).toMatchObject({ state: 'deleted', deletedReason: 'owner' });
  });
});
