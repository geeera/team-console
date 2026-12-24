import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import {
  memoryPersistedStateStorage,
  PERSISTED_STATE_STORAGE,
  PersistedStateStore,
} from '@console/shared/persisted-state';
import { attachmentFixture, LIMITS_FIXTURE, uploadFixture } from '@console/entities/attachment';
import { ItemComment } from './item-comment';

const URL = '/api/v1/projects/team-console/items/7/comments';
const COMMENT = {
  id: 1,
  kind: 'comment',
  author: { kind: 'owner', name: 'owner' },
  body: '/approve',
  createdAt: '2026-11-05T10:00:00Z',
  source: 'console',
  sourceUrl: null,
};

function setup(isDecisionWaiting = false, canAttach = false) {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideConsoleI18n(),
      { provide: PERSISTED_STATE_STORAGE, useValue: memoryPersistedStateStorage() },
    ],
  });
  const fixture = TestBed.createComponent(ItemComment);
  fixture.componentRef.setInput('slug', 'team-console');
  fixture.componentRef.setInput('number', 7);
  fixture.componentRef.setInput('isDecisionWaiting', isDecisionWaiting);
  fixture.componentRef.setInput('canAttach', canAttach);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const field = root.querySelector<HTMLTextAreaElement>(
    '[data-testid="comment-field"]',
  ) as HTMLTextAreaElement;
  const type = (value: string): void => {
    field.value = value;
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  return {
    fixture,
    root,
    field,
    type,
    http: TestBed.inject(HttpTestingController),
    drafts: TestBed.inject(PersistedStateStore),
  };
}

describe('ItemComment', () => {
  it('says a /command line is not a decision, and sends it as a plain comment', async () => {
    const { fixture, root, type, http, drafts } = setup(true);
    type('/approve');
    expect(root.querySelector('[data-testid="comment-command-note"]')?.textContent).toContain('«Утвердить»');
    expect(drafts.taskDraftOf('team-console', 7)?.comment).toBe('/approve');
    const sent = fixture.componentInstance.send();
    const request = http.expectOne(URL);
    expect(request.request.body).toEqual({ body: '/approve' });
    expect(request.request.headers.get('Idempotency-Key')).toBeTruthy();
    request.flush(COMMENT, { status: 201, statusText: 'Created' });
    await sent;
    fixture.detectChanges();
    expect(drafts.taskDraftOf('team-console', 7)).toBeUndefined();
    expect(root.querySelector<HTMLTextAreaElement>('[data-testid="comment-field"]')?.value).toBe('');
  });

  it('hands a dropped send up with a retry that reuses the key', async () => {
    const { fixture, type, http } = setup();
    const failed = vi.fn();
    fixture.componentInstance.failed.subscribe(failed);
    type('Looks good');
    const sent = fixture.componentInstance.send();
    const first = http.expectOne(URL);
    const key = first.request.headers.get('Idempotency-Key');
    first.error(new ProgressEvent('error'), { status: 0 });
    await sent;
    expect(failed).toHaveBeenCalledWith(
      expect.objectContaining({ failure: expect.objectContaining({ kind: 'network' }) }),
    );
    const retry = failed.mock.calls[0]?.[0].retry as () => Promise<void>;
    const again = retry();
    const second = http.expectOne(URL);
    expect(second.request.headers.get('Idempotency-Key')).toBe(key);
    second.flush({ ...COMMENT, body: 'Looks good' }, { status: 201, statusText: 'Created' });
    await again;
  });

  it('sends nothing when the box is empty or the screen is offline', async () => {
    const { fixture, type, http } = setup();
    await fixture.componentInstance.send();
    fixture.componentRef.setInput('off', 'Нет сети');
    type('Hello');
    await fixture.componentInstance.send();
    http.expectNone(URL);
  });
});

describe('ItemComment with files (#1555)', () => {
  const FILES = '/api/v1/projects/team-console/attachments';
  const FILE = attachmentFixture({ name: 'notes.txt', mediaType: 'text/plain', kind: 'text' });

  async function withFiles() {
    const box = setup(false, true);
    const settle = async (): Promise<void> => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      box.fixture.detectChanges();
    };
    box.http.expectOne(`${FILES}/limits`).flush(LIMITS_FIXTURE);
    await settle();
    const pick = async (): Promise<void> => {
      const input = box.root.querySelector<HTMLInputElement>('[data-testid="attach-input"]');
      if (input === null) throw new Error('no file input');
      Object.defineProperty(input, 'files', { value: [new File(['x'], 'notes.txt')], configurable: true });
      input.dispatchEvent(new Event('change'));
      await settle();
    };
    const upload = async (): Promise<void> => {
      box.http.expectOne(FILES).flush(uploadFixture({ id: FILE.id }));
      await settle();
      box.http.expectOne(`${FILES}/${FILE.id}/parts/1`).flush({ n: 1, etag: 'e' });
      await settle();
      box.http.expectOne(`${FILES}/${FILE.id}/complete`).flush(FILE);
      await settle();
    };
    const button = (): string =>
      box.root.querySelector('[data-testid="comment-send"]')?.textContent?.trim() ?? '';
    return { ...box, settle, pick, upload, button };
  }

  it('asks nobody but the owner about files', () => {
    const { root, http } = setup();
    http.expectNone(`${FILES}/limits`);
    expect(root.querySelector('[data-testid="attach-button"]')).toBeNull();
  });

  it('sends files alone, waiting for the one on its way, then starts empty', async () => {
    const { fixture, root, http, pick, upload, settle, button, field } = await withFiles();
    document.body.append(root);
    await pick();
    const sent = fixture.componentInstance.send();
    await settle();
    expect(button()).toBe('Отправим после загрузки');
    http.expectNone(URL);
    await upload();
    const request = http.expectOne(URL);
    expect(request.request.body).toEqual({ attachments: [FILE.id] });
    request.flush({ ...COMMENT, body: '[files]' }, { status: 201, statusText: 'Created' });
    await sent;
    await settle();
    expect(root.querySelector('[data-testid="attach-row"]')).toBeNull();
    expect(document.activeElement).toBe(field);
    root.remove();
  });

  it('holds the send on a failed file and says so', async () => {
    const { fixture, root, http, pick, settle, type } = await withFiles();
    type('With a file');
    await pick();
    http.expectOne(FILES).flush(null, { status: 500, statusText: 'x' });
    await settle();
    await fixture.componentInstance.send();
    await settle();
    http.expectNone(URL);
    expect(root.querySelector('[data-testid="attach-notice"]')?.textContent).toContain(
      'Один из файлов не загрузился',
    );
  });

  it('keeps the key of a dropped send only while its files are the same', async () => {
    const { fixture, http, pick, upload, type, settle } = await withFiles();
    type('Look');
    let sent = fixture.componentInstance.send();
    const first = http.expectOne(URL);
    first.error(new ProgressEvent('error'), { status: 0 });
    await sent;
    await pick();
    await upload();
    sent = fixture.componentInstance.send();
    await settle();
    const second = http.expectOne(URL);
    expect(second.request.body).toEqual({ body: 'Look', attachments: [FILE.id] });
    expect(second.request.headers.get('Idempotency-Key')).not.toBe(
      first.request.headers.get('Idempotency-Key'),
    );
    second.flush(COMMENT, { status: 201, statusText: 'Created' });
    await sent;
  });
});
