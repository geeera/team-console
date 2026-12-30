import { LiveAnnouncer } from '@angular/cdk/a11y';
import { ChangeDetectionStrategy, Component, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NetworkStatus } from '@console/shared/api';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { AttachmentLimitsDto } from '@shared/contracts';
import { AttachButton } from './attach-button';
import { AttachField } from './attach-field';
import { attachmentFixture, LIMITS_FIXTURE, uploadFixture } from './attachment.fixture';
import { attachmentFailureOfKind, type AttachmentResult } from './attachment-failure';
import { AttachmentsApi } from './attachments.api';

@Component({
  imports: [AttachButton, AttachField],
  template: `<form>
      <tc-attach-field #files [slug]="slug()" [canAttach]="canAttach()" [locked]="locked()" />
      <textarea></textarea>
      <tc-attach-button [field]="files" />
    </form>
    <p id="outside"></p>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class Host {
  readonly slug = signal('team-console');
  readonly canAttach = signal(true);
  readonly locked = signal(false);
  readonly field = viewChild.required(AttachField);
}

const textFile = (name: string, body = 'x'): File => new File([body], name, { type: 'text/plain' });

async function setup(limits: AttachmentResult<AttachmentLimitsDto> = { ok: true, value: LIMITS_FIXTURE }) {
  let made = 0;
  const online = signal(true);
  const api = {
    limits: vi.fn(async () => limits),
    create: vi.fn(async (_slug: string, file: { name: string }) => {
      made += 1;
      if (_slug === 'read-only') {
        return { ok: false as const, failure: attachmentFailureOfKind('forbidden') };
      }
      const id = `01KD00000000000000000000${String(made).padStart(2, '0')}`;
      return { ok: true as const, value: uploadFixture({ id, name: file.name }) };
    }),
    part: vi.fn(async (_s: string, _i: string, n: number) => ({ ok: true, value: { n, etag: 'e' } })),
    complete: vi.fn(
      async (_s: string, id: string): Promise<AttachmentResult<ReturnType<typeof attachmentFixture>>> => ({
        ok: true,
        value: attachmentFixture({ id }),
      }),
    ),
    remove: vi.fn(async () => ({ ok: true, value: null })),
  };
  const announce = vi.fn<(text: string) => Promise<void>>(async () => undefined);
  TestBed.configureTestingModule({
    providers: [
      provideConsoleI18n(),
      { provide: AttachmentsApi, useValue: api },
      { provide: NetworkStatus, useValue: { online } },
      { provide: LiveAnnouncer, useValue: { announce } },
    ],
  });
  const fixture = TestBed.createComponent(Host);
  const root = fixture.nativeElement as HTMLElement;
  document.body.append(root);
  const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    await fixture.whenStable();
  };
  await settle();
  const one = <T extends HTMLElement>(testId: string): T | null =>
    root.querySelector<T>(`[data-testid="${testId}"]`);
  const all = (testId: string): HTMLElement[] =>
    Array.from(root.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`));
  const pick = async (...files: File[]): Promise<void> => {
    const input = one<HTMLInputElement>('attach-input');
    if (input === null) throw new Error('no file input');
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new Event('change'));
    await settle();
  };
  /** jsdom has no `DataTransfer`, `DragEvent` or `ClipboardEvent`: a plain event with what the control reads. */
  const fire = async (target: EventTarget, type: string, more: object): Promise<Event> => {
    const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), more);
    target.dispatchEvent(event);
    await settle();
    return event;
  };
  const said = (): string[] => announce.mock.calls.map((call) => call[0]);
  return { fixture, root, api, online, settle, one, all, pick, fire, said, host: fixture.componentInstance };
}

const dropOf = (files: File[], folders = 0) => ({
  dataTransfer: {
    types: ['Files'],
    dropEffect: 'none',
    items: [
      ...files.map((file) => ({ kind: 'file', getAsFile: () => file, webkitGetAsEntry: () => null })),
      ...Array.from({ length: folders }, () => ({
        kind: 'file',
        getAsFile: () => new File([], 'folder'),
        webkitGetAsEntry: () => ({ isDirectory: true }),
      })),
    ],
  },
});

describe('AttachField', () => {
  afterEach(() => document.body.replaceChildren());

  it.each([
    ['files are off', { ok: true, value: { enabled: false } }],
    ['the limits read failed', { ok: false, failure: attachmentFailureOfKind('connection') }],
  ] satisfies [string, AttachmentResult<AttachmentLimitsDto>][])(
    'shows and does nothing when %s',
    async (_why, limits) => {
      const { root, one, fire, api } = await setup(limits);
      expect(one('attach-button')).toBeNull();
      expect(one('attach-input')).toBeNull();
      const form = root.querySelector('form') as HTMLElement;
      const over = await fire(form, 'dragover', dropOf([textFile('a.txt')]));
      expect(over.defaultPrevented).toBe(false);
      await fire(form, 'drop', dropOf([textFile('a.txt')]));
      await fire(form, 'paste', { clipboardData: { files: [textFile('a.txt')] } });
      expect(one('attach-rows')).toBeNull();
      expect(api.create).not.toHaveBeenCalled();
    },
  );

  it('scrolls its own list to the file just added, and back to one that is refused', async () => {
    const { all, one, pick, api } = await setup();
    // A phone's strip: 300 px wide, a row every 250 px.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const row = all('attach-row').indexOf(this);
      const left = row < 0 ? 0 : row * 250 - (this.parentElement?.scrollLeft ?? 0);
      return new DOMRect(left, 0, row < 0 ? 300 : 240, 40);
    });
    try {
      let refuse = (): void => undefined;
      const refused = new Promise<void>((resolve) => (refuse = resolve));
      api.complete.mockImplementationOnce(async () => {
        await refused;
        return { ok: false, failure: attachmentFailureOfKind('error') };
      });
      await pick(textFile('a.txt'), textFile('b.txt'), textFile('c.txt'));
      expect(one('attach-rows')?.scrollLeft).toBe(440);
      refuse();
      await vi.waitFor(() => expect(all('attach-row')[0]?.dataset['state']).toBe('failed'));
      await vi.waitFor(() => expect(one('attach-rows')?.scrollLeft).toBe(0));
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('keeps files in sight, refused, after a move to a project that takes none, and sends them once moved back', async () => {
    const { host, one, all, pick, settle } = await setup();
    await pick(textFile('a.txt'));
    expect(host.field().ids()).toHaveLength(1);
    host.slug.set('read-only');
    host.canAttach.set(false);
    await settle();
    expect(one('attach-button')).toBeNull();
    expect(all('attach-row').map((row) => row.dataset['state'])).toEqual(['failed']);
    expect(host.field().ids()).toEqual([]);
    expect(host.field().hasFailed()).toBe(true);
    host.slug.set('team-console');
    host.canAttach.set(true);
    await settle();
    expect(all('attach-row').map((row) => row.dataset['state'])).toEqual(['ready']);
  });

  it('offers nothing to a member', async () => {
    const { fixture, host, one, settle } = await setup();
    host.canAttach.set(false);
    fixture.detectChanges();
    await settle();
    expect(one('attach-button')).toBeNull();
  });

  it('uploads what was picked, shows its size, and says it once', async () => {
    const { pick, all, one, host, said, api } = await setup();
    expect(one('attach-button')?.getAttribute('aria-label')).toBe('Прикрепить файлы');
    await pick(textFile('notes.txt'));
    const [row] = all('attach-row');
    expect(row?.dataset['state']).toBe('ready');
    expect(row?.querySelector('.tc-sr-only')?.textContent).toBe('notes.txt');
    expect(row?.querySelector('.tc-sr-only')?.getAttribute('dir')).toBe('auto');
    expect(row?.textContent).toContain('1,2');
    expect(one('attach-rows')?.hasAttribute('data-unsaved')).toBe(true);
    expect(host.field().ids()).toEqual(['01KD0000000000000000000001']);
    await vi.waitFor(() => expect(said()).toEqual(['Прикреплено файлов: 1. notes.txt: загружен']));
    // The thumbnail comes from the console's own address, and only once the server called it an image.
    expect(row?.querySelector('img')?.getAttribute('src')).toBe(
      `/api/v1/projects/team-console/attachments/${String(api.complete.mock.calls[0]?.[1])}/content?ngsw-bypass=1`,
    );
    row?.querySelector('img')?.dispatchEvent(new Event('error'));
    await pick();
    expect(row?.querySelector('img')).toBeNull();
  });

  it('writes a file name as text, never as markup', async () => {
    const { pick, all } = await setup();
    await pick(textFile('<img src=x onerror=alert(1)>.txt'));
    expect(all('attach-row')[0]?.querySelector('tc-attachment-name img')).toBeNull();
    expect(all('attach-row')[0]?.textContent).toContain('<img src=x onerror=alert(1)>.txt');
  });

  it('attaches a pasted picture under the moment’s name and leaves pasted text alone', async () => {
    const { root, fire, api } = await setup();
    const field = root.querySelector('textarea') as HTMLElement;
    const text = await fire(field, 'paste', { clipboardData: { files: [] } });
    expect(text.defaultPrevented).toBe(false);
    expect(api.create).not.toHaveBeenCalled();
    await fire(field, 'paste', {
      clipboardData: { files: [new File(['x'], 'image.png', { type: 'image/png' })] },
    });
    expect(api.create.mock.calls[0]?.[1].name).toMatch(/^Снимок экрана \d\d\.\d\d\.\d{4} \d\d-\d\d\.png$/);
  });

  it('takes a drop over the form, and keeps the page when a file lands beside it', async () => {
    const { root, one, all, fire } = await setup();
    const form = root.querySelector('form') as HTMLElement;
    const outside = root.querySelector('#outside') as HTMLElement;
    await fire(form, 'dragover', dropOf([]));
    expect(one('attach-drop')?.textContent?.trim()).toBe('Отпустите, чтобы прикрепить');
    await fire(outside, 'dragover', dropOf([]));
    expect(one('attach-drop')).toBeNull();
    const beside = await fire(outside, 'drop', dropOf([textFile('a.txt')]));
    expect(beside.defaultPrevented).toBe(true);
    expect(all('attach-row')).toHaveLength(0);
    await fire(form, 'drop', dropOf([textFile('a.txt')], 1));
    expect(all('attach-row')).toHaveLength(1);
    expect(one('attach-notice')?.textContent?.trim()).toBe('Папку прикрепить нельзя. Выберите файлы');
    // A drag of selected text is the field's own.
    const words = await fire(form, 'dragover', { dataTransfer: { types: ['text/plain'] } });
    expect(words.defaultPrevented).toBe(false);
  });

  it('says why a file was refused and how many fit', async () => {
    const { pick, all, one } = await setup();
    await pick(new File([], 'empty.txt'));
    expect(one('attach-reason')?.textContent?.trim()).toBe('Файл пустой');
    expect(one('attach-retry')).toBeNull();
    await pick(...Array.from({ length: 12 }, (_, n) => textFile(`${String(n)}.txt`)));
    expect(all('attach-row')).toHaveLength(10);
    expect(one('attach-notice')?.textContent?.trim()).toBe(
      'За один раз можно прикрепить не больше 10 файлов',
    );
  });

  it('shows a dropped connection with a retry, and holds Send on it', async () => {
    const { pick, one, api, host, settle, fixture } = await setup();
    api.complete.mockResolvedValueOnce({ ok: false, failure: attachmentFailureOfKind('connection') });
    await pick(textFile('a.txt'));
    expect(one('attach-reason')?.textContent?.trim()).toBe('Связь прервалась');
    expect(host.field().hasFailed()).toBe(true);
    host.field().showProblem();
    fixture.detectChanges();
    await settle();
    expect(document.activeElement).toBe(one('attach-retry'));
    expect(one('attach-notice')?.textContent).toContain('Один из файлов не загрузился');
    one('attach-retry')?.click();
    await settle();
    expect(host.field().ids()).toHaveLength(1);
    expect(one('attach-notice')).toBeNull();
  });

  it('waits offline in words, then goes on by itself', async () => {
    const { pick, one, online, settle, host } = await setup();
    online.set(false);
    await pick(textFile('a.txt'));
    expect(one('attach-row')?.textContent).toContain('Нет сети. Загрузка продолжится, когда связь вернётся');
    online.set(true);
    await settle();
    expect(host.field().ids()).toHaveLength(1);
  });

  it('moves the focus on after a removal: the next row, then the paperclip', async () => {
    const { pick, all, one, settle } = await setup();
    await pick(textFile('a.txt'), textFile('b.txt'));
    all('attach-remove')[0]?.click();
    await settle();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Убрать b.txt');
    all('attach-remove')[0]?.click();
    await settle();
    expect(document.activeElement).toBe(one('attach-button'));
  });

  it('keeps the files as they are while the message is sent', async () => {
    const { pick, one, all, host, settle } = await setup();
    await pick(textFile('a.txt'));
    host.locked.set(true);
    await settle();
    one('attach-remove')?.click();
    await pick(textFile('b.txt'));
    expect(all('attach-row')).toHaveLength(1);
  });

  it('says every file once when several finish together, a failed one with its reason', async () => {
    const { pick, api, said } = await setup();
    api.complete.mockResolvedValueOnce({ ok: false, failure: attachmentFailureOfKind('budget') });
    await pick(textFile('a.txt'), textFile('b.txt'), textFile('c.txt'));
    await vi.waitFor(() => expect(said()).not.toEqual([]));
    expect(said()).toEqual([
      'Прикреплено файлов: 3. a.txt: На сегодня лимит загрузок исчерпан. Попробуйте завтра. ' +
        'b.txt: загружен. c.txt: загружен',
    ]);
  });

  it('uploads nothing into another project before the message on its way is answered', async () => {
    const { pick, one, api, host, settle } = await setup();
    await pick(new File(['x'], 'a.png', { type: 'image/png' }));
    host.locked.set(true);
    await settle();
    host.slug.set('other');
    await settle();
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(api.remove).not.toHaveBeenCalled();
    expect(host.field().ids()).toHaveLength(1);
    expect(one('attach-row')?.querySelector('img')?.getAttribute('src')).toContain('/projects/team-console/');
    host.locked.set(false);
    await settle();
    expect(api.create.mock.calls.map((call) => call[0])).toEqual(['team-console', 'other']);
  });

  it('takes a refusal over the files, and no other', async () => {
    const { pick, one, host, settle } = await setup();
    await pick(textFile('a.txt'));
    expect(host.field().tookRefusal('item-closed')).toBe(false);
    expect(host.field().tookRefusal('attachment-not-linkable')).toBe(true);
    await settle();
    expect(one('attach-reason')?.textContent?.trim()).toBe('Загрузите файл ещё раз');
    expect(one('attach-notice')?.textContent?.trim()).toBe(
      'Один из файлов удалён или уже отправлен. Загрузите файлы ещё раз или уберите их',
    );
  });

  it('leaves the refusal of an earlier send to the host when none of its files is here', async () => {
    const { pick, one, host, settle } = await setup();
    await pick(textFile('a.txt'));
    expect(host.field().tookRefusal('attachment-not-found', ['01KD0000000000000000000009'])).toBe(false);
    await settle();
    expect(one('attach-row')?.getAttribute('data-state')).toBe('ready');
    expect(one('attach-notice')).toBeNull();
  });

  it('deletes unsent files when the form goes away', async () => {
    const { pick, fixture, api } = await setup();
    await pick(textFile('a.txt'));
    fixture.destroy();
    expect(api.remove).toHaveBeenCalledTimes(1);
  });

  it('says what the team gets of a video, and offers another try for frames the connection lost', async () => {
    const { api, one, pick, settle, said } = await setup();
    const id = '01KD0000000000000000000001';
    api.complete.mockResolvedValue({
      ok: true,
      value: attachmentFixture({ id, name: 'clip.mp4', mediaType: 'video/mp4', kind: 'video' }),
    });
    const makeFrames = vi
      .spyOn(await import('./video-frames'), 'videoFramesOf')
      .mockResolvedValueOnce([{ ms: 500, picture: new Blob(['frame']) }]);
    api.create.mockImplementation(async (_slug: string, file: { name: string }) =>
      file.name === 'clip.mp4'
        ? { ok: true as const, value: uploadFixture({ id, name: file.name }) }
        : { ok: false as const, failure: attachmentFailureOfKind('connection') },
    );
    await pick(new File(['x'], 'clip.mp4', { type: 'video/mp4' }));
    await settle();
    expect(makeFrames).toHaveBeenCalledTimes(1);
    expect(one('attach-frames-missing')?.textContent).toBe('Кадры не получились');
    expect(one('attach-video-hint')?.textContent).toContain('команда его не увидит');
    await vi.waitFor(() => expect(said().join(' ')).toContain('clip.mp4: Кадры не получились'), 3000);
    api.create.mockImplementation(async (_slug: string, file: { name: string }) => ({
      ok: true as const,
      value: uploadFixture({ id: '01KD0000000000000000000002', name: file.name }),
    }));
    one('attach-retry')?.click();
    await settle();
    expect(one('attach-frames-missing')).toBeNull();
    expect(one('attach-retry')).toBeNull();
    expect(one('attach-video-hint')?.textContent).toContain('не услышит звук');
  });
});
