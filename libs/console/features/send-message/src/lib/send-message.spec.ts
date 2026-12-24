import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ChatStore, chatStatusFixture, ownerMessageFixture, projectChatUrl } from '@console/entities/chat';
import { provideConsoleI18n } from '@console/shared/i18n';
import {
  memoryPersistedStateStorage,
  PERSISTED_STATE_STORAGE,
  PersistedStateStore,
} from '@console/shared/persisted-state';
import { PROBLEM_TYPE_PREFIX } from '@shared/contracts';
import { SendMessage } from './send-message';

const SLUG = 'team-console';
const URL = projectChatUrl(SLUG);

function setup() {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideConsoleI18n(),
      ChatStore,
      { provide: PERSISTED_STATE_STORAGE, useValue: memoryPersistedStateStorage() },
    ],
  });
  const store = TestBed.inject(ChatStore);
  // The composer sends through the thread's store; its slug is the one being watched.
  store.slug.set(SLUG);
  const fixture = TestBed.createComponent(SendMessage);
  fixture.componentRef.setInput('slug', SLUG);
  fixture.componentRef.setInput('name', 'Team Console');
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const field = root.querySelector('[data-testid="chat-field"]') as HTMLTextAreaElement;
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
    store,
    http: TestBed.inject(HttpTestingController),
    drafts: TestBed.inject(PersistedStateStore),
    send: () => root.querySelector('[data-testid="chat-send"]') as HTMLButtonElement,
  };
}

const problem = (status: number, slug: string, extra: Record<string, unknown> = {}) => ({
  body: { type: `${PROBLEM_TYPE_PREFIX}${slug}`, title: 'x', status, ...extra },
  status,
  statusText: 'refused',
});

describe('SendMessage', () => {
  it('names the PM of the project, keeps the draft on the device and clears it only once the message is stored', async () => {
    const { fixture, type, http, drafts, field, root } = setup();
    expect(field.placeholder).toBe('Написать PM проекта Team Console');
    expect(root.querySelector('label')?.textContent).toBe('Сообщение');
    type('What is new?');
    expect(drafts.projects()[SLUG]?.chatDraft).toBe('What is new?');

    const sent = fixture.componentInstance.send();
    const request = http.expectOne(URL);
    expect(request.request.body).toMatchObject({ body: 'What is new?' });
    expect(drafts.projects()[SLUG]?.chatDraft).toBe('What is new?');
    request.flush(
      {
        message: ownerMessageFixture({ body: 'What is new?' }),
        status: chatStatusFixture({ wake: 'queued' }),
      },
      { status: 201, statusText: 'Created' },
    );
    await sent;
    fixture.detectChanges();
    expect(drafts.projects()[SLUG]?.chatDraft).toBe('');
    expect(field.value).toBe('');
  });

  it('posts once on a double tap: Send is off while the first request is on its way', async () => {
    const { fixture, type, http, send, store } = setup();
    type('Hello');
    const first = fixture.componentInstance.send();
    fixture.detectChanges();
    expect(send().getAttribute('aria-disabled')).toBe('true');
    await fixture.componentInstance.send();
    send().click();
    const requests = http.match(URL);
    expect(requests).toHaveLength(1);
    requests[0]?.flush(
      { message: ownerMessageFixture({ body: 'Hello' }), status: chatStatusFixture() },
      { status: 201, statusText: 'Created' },
    );
    await first;
    expect(store.messages()).toHaveLength(1);
  });

  it('keeps the text and the key after a drop, so Retry resends the same message under the same key', async () => {
    const { fixture, type, http, drafts, root } = setup();
    type('Hello');
    const first = fixture.componentInstance.send();
    const dropped = http.expectOne(URL);
    const key = (dropped.request.body as { clientKey: string }).clientKey;
    dropped.error(new ProgressEvent('error'), { status: 0 });
    await first;
    fixture.detectChanges();
    expect(drafts.projects()[SLUG]?.chatDraft).toBe('Hello');
    expect(root.querySelector('[data-testid="chat-send-error"]')?.textContent).toContain('Нет сети');

    const second = fixture.componentInstance.send();
    const retried = http.expectOne(URL);
    expect(retried.request.body).toEqual({ body: 'Hello', clientKey: key });
    retried.flush({ message: ownerMessageFixture({ body: 'Hello' }), status: chatStatusFixture() });
    await second;
    fixture.detectChanges();
    expect(drafts.projects()[SLUG]?.chatDraft).toBe('');
    expect(root.querySelector('[data-testid="chat-send-error"]')).toBeNull();
  });

  it('sends a changed text under a new key', async () => {
    const { fixture, type, http } = setup();
    type('Hello');
    const first = fixture.componentInstance.send();
    const dropped = http.expectOne(URL);
    const key = (dropped.request.body as { clientKey: string }).clientKey;
    dropped.error(new ProgressEvent('error'), { status: 0 });
    await first;
    type('Hello again');
    const second = fixture.componentInstance.send();
    const next = http.expectOne(URL);
    expect((next.request.body as { clientKey: string }).clientKey).not.toBe(key);
    next.flush({ message: ownerMessageFixture({ body: 'Hello again' }), status: chatStatusFixture() });
    await second;
  });

  it('shows the wait of a 429 and never retries by itself; a 422 marks the field', async () => {
    const { fixture, type, http, root, field } = setup();
    type('Hello');
    const limited = fixture.componentInstance.send();
    http.expectOne(URL).flush(problem(429, 'rate-limited').body, { status: 429, statusText: 'Too Many' });
    await limited;
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="chat-send-error"]')?.textContent).toContain('Подождите минуту');
    http.expectNone(URL);
    expect(field.getAttribute('aria-invalid')).toBeNull();

    const invalid = fixture.componentInstance.send();
    http.expectOne(URL).flush(problem(422, 'chat-invalid', { field: 'body' }).body, {
      status: 422,
      statusText: 'Unprocessable',
    });
    await invalid;
    fixture.detectChanges();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.getAttribute('aria-describedby')).toContain('-error');
  });

  it('clears the text when the thread retries the same not-sent message and it lands', async () => {
    const { fixture, type, http, drafts, store } = setup();
    type('Hello');
    const first = fixture.componentInstance.send();
    const dropped = http.expectOne(URL);
    const key = (dropped.request.body as { clientKey: string }).clientKey;
    dropped.error(new ProgressEvent('error'), { status: 0 });
    await first;
    expect(store.pending()).toHaveLength(1);

    const retried = store.retry(key);
    http
      .expectOne(URL)
      .flush({ message: ownerMessageFixture({ body: 'Hello' }), status: chatStatusFixture() });
    await retried;
    fixture.detectChanges();
    await fixture.whenStable();
    expect(drafts.projects()[SLUG]?.chatDraft).toBe('');
  });

  it('does not send an empty or blank draft', () => {
    const { fixture, type, http } = setup();
    type('   ');
    void fixture.componentInstance.send();
    http.expectNone(URL);
  });

  it('fill puts the text in the persisted draft and focuses the field with the caret at the end, sending nothing', () => {
    const { fixture, http, drafts, field } = setup();
    document.body.appendChild(fixture.nativeElement as HTMLElement);
    try {
      fixture.componentInstance.fill('Что сейчас в работе?');
      fixture.detectChanges();
      expect(drafts.projects()[SLUG]?.chatDraft).toBe('Что сейчас в работе?');
      expect(field.value).toBe('Что сейчас в работе?');
      expect(document.activeElement).toBe(field);
      expect(field.selectionStart).toBe('Что сейчас в работе?'.length);
      expect(field.selectionEnd).toBe('Что сейчас в работе?'.length);
      http.expectNone(URL);
    } finally {
      (fixture.nativeElement as HTMLElement).remove();
    }
  });

  // #1544: a chip's text is not a draft (hasDraft stays false) exactly while the field holds it unchanged.
  it('fill is not a draft; a second fill replaces the text and is still not a draft', () => {
    const { fixture, field } = setup();
    fixture.componentInstance.fill('Что сейчас в работе?');
    fixture.detectChanges();
    expect(fixture.componentInstance.hasDraft()).toBe(false);

    fixture.componentInstance.fill('Что мешает команде?');
    fixture.detectChanges();
    expect(field.value).toBe('Что мешает команде?');
    expect(fixture.componentInstance.hasDraft()).toBe(false);
  });

  it('editing a filled suggestion turns it into a draft', () => {
    const { fixture, type } = setup();
    fixture.componentInstance.fill('Что сейчас в работе?');
    fixture.detectChanges();
    expect(fixture.componentInstance.hasDraft()).toBe(false);

    type('Что сейчас в работе? И ещё кое-что');
    expect(fixture.componentInstance.hasDraft()).toBe(true);
  });

  it('clearing an edited draft turns hasDraft off again', () => {
    const { fixture, type } = setup();
    fixture.componentInstance.fill('Что сейчас в работе?');
    fixture.detectChanges();
    type('Что сейчас в работе? И ещё кое-что');
    expect(fixture.componentInstance.hasDraft()).toBe(true);

    type('');
    expect(fixture.componentInstance.hasDraft()).toBe(false);
  });
});
