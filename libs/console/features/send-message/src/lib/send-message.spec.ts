import { LiveAnnouncer } from '@angular/cdk/a11y';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { attachmentFixture, LIMITS_FIXTURE, uploadFixture } from '@console/entities/attachment';
import {
  CHAT_FIXTURE_IDS,
  chatActionFixture,
  chatDecisionFixture,
  ChatStore,
  chatStatusFixture,
  ownerMessageFixture,
  pmMessageFixture,
  projectChatUrl,
} from '@console/entities/chat';
import { provideConsoleI18n } from '@console/shared/i18n';
import {
  memoryPersistedStateStorage,
  PERSISTED_STATE_STORAGE,
  PersistedStateStore,
} from '@console/shared/persisted-state';
import { PROBLEM_TYPE_PREFIX, type ChatActionDto } from '@shared/contracts';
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

  describe('the confirmation chip (#1553)', () => {
    const CARD = chatActionFixture();
    const NEWER = chatActionFixture({
      id: CHAT_FIXTURE_IDS.otherAction,
      messageId: CHAT_FIXTURE_IDS.fourth,
      kind: 'item.plan',
      target: { item: 12 },
      link: { itemKey: 'TC-12' },
      text: null,
      change: { sprint: 2 },
    });

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-30T10:45:00.000Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    function withCard(): ReturnType<typeof setup> {
      const parts = setup();
      parts.store.messages.set([ownerMessageFixture(), pmMessageFixture({ action: CARD })]);
      parts.fixture.detectChanges();
      return parts;
    }

    const DECISION = chatDecisionFixture();

    function withDecision(): ReturnType<typeof setup> {
      const parts = setup();
      parts.store.messages.set([ownerMessageFixture(), pmMessageFixture({ action: DECISION })]);
      parts.fixture.detectChanges();
      return parts;
    }

    const chip = (root: HTMLElement) => root.querySelector('[data-testid="chat-confirm-chip"]');

    it('attaches «Подтверждаю: …» to the newest open card and sends confirms with a confirmation word only', async () => {
      const { fixture, root, type, http, field } = withCard();
      expect(chip(root)?.textContent).toContain('Подтверждаю: создать задачу');
      expect(field.getAttribute('aria-describedby')).toContain('-chip');

      type('Да!');
      const sent = fixture.componentInstance.send();
      const request = http.expectOne(URL);
      expect(request.request.body).toMatchObject({ body: 'Да!', confirms: CARD.id });
      request.flush(
        {
          message: ownerMessageFixture({ id: CHAT_FIXTURE_IDS.third, body: 'Да!' }),
          status: chatStatusFixture(),
          action: chatActionFixture({ state: 'executed', changedAt: '2026-11-30T10:45:00.000Z' }),
        },
        { status: 201, statusText: 'Created' },
      );
      await sent;
      fixture.detectChanges();
      expect(chip(root)).toBeNull();
    });

    it('attaches no chip to a card this console does not understand (#1590)', () => {
      const parts = setup();
      parts.store.messages.set([
        ownerMessageFixture(),
        pmMessageFixture({ action: chatActionFixture({ kind: 'decision.approve' }) }),
      ]);
      parts.fixture.detectChanges();
      expect(chip(parts.root)).toBeNull();
      parts.store.messages.set([
        ownerMessageFixture(),
        pmMessageFixture({
          action: chatActionFixture({
            change: { kind: 'feature', label: 'urgent' } as ChatActionDto['change'],
          }),
        }),
      ]);
      parts.fixture.detectChanges();
      expect(chip(parts.root)).toBeNull();
    });

    it('takes a decision card’s own word, with or without its key, and never «да» (#1553 slice 4)', async () => {
      const { fixture, root, type, http, store } = setup();
      const decision = chatDecisionFixture();
      store.messages.set([ownerMessageFixture(), pmMessageFixture({ action: decision })]);
      fixture.detectChanges();
      expect(chip(root)?.textContent).toContain('Подтверждаю: одобрить TC-12');
      expect(root.querySelector('[data-testid="chat-confirm-chip-hint"]')?.textContent).toContain(
        'Ответ «одобряю TC-12» подтвердит эту карточку.',
      );
      const bodyOf = async (text: string): Promise<unknown> => {
        type(text);
        const sent = fixture.componentInstance.send();
        const request = http.expectOne(URL);
        request.flush(
          { message: ownerMessageFixture({ id: CHAT_FIXTURE_IDS.third }), status: chatStatusFixture() },
          { status: 201, statusText: 'Created' },
        );
        await sent;
        fixture.detectChanges();
        return request.request.body;
      };
      expect(await bodyOf('да')).not.toHaveProperty('confirms');
      expect(await bodyOf('отклоняю TC-12')).not.toHaveProperty('confirms');
      expect(await bodyOf('одобряю TC-13')).not.toHaveProperty('confirms');
      expect(await bodyOf('Одобряю TC-12.')).toMatchObject({ confirms: decision.id });
    });

    it('puts no chip on a decision only the card’s button confirms', () => {
      const { fixture, root, store } = setup();
      store.messages.set([
        ownerMessageFixture(),
        pmMessageFixture({ action: chatDecisionFixture({ confirmWith: 'tap' }) }),
      ]);
      fixture.detectChanges();
      expect(chip(root)).toBeNull();
    });

    it('sends any other text as an ordinary message, keeping the chip', async () => {
      const { fixture, root, type, http } = withCard();
      type('да, но назовите иначе');
      const sent = fixture.componentInstance.send();
      const request = http.expectOne(URL);
      expect(request.request.body).not.toHaveProperty('confirms');
      request.flush(
        { message: ownerMessageFixture({ id: CHAT_FIXTURE_IDS.third }), status: chatStatusFixture() },
        { status: 201, statusText: 'Created' },
      );
      await sent;
      fixture.detectChanges();
      expect(chip(root)).not.toBeNull();
    });

    it('keeps the chip when the refusal asks for the word with its key, which then confirms (#1553 slice 4)', async () => {
      const { fixture, root, type, http } = withDecision();
      type('одобряю');
      const first = fixture.componentInstance.send();
      const refused = problem(422, 'chat-confirm-word', { confirm: 'key' });
      http.expectOne(URL).flush(refused.body, refused);
      await first;
      fixture.detectChanges();
      expect(chip(root)).not.toBeNull();
      expect(root.querySelector('[data-testid="chat-confirm-chip-hint"]')?.textContent).toContain(
        '«одобряю TC-12»',
      );
      type('одобряю TC-12');
      void fixture.componentInstance.send();
      expect(http.expectOne(URL).request.body).toMatchObject({ confirms: DECISION.id });
    });

    it('drops the chip when only the card’s button confirms', async () => {
      const { fixture, root, type, http } = withDecision();
      type('одобряю');
      const sent = fixture.componentInstance.send();
      const refused = problem(422, 'chat-confirm-word', { confirm: 'tap' });
      http.expectOne(URL).flush(refused.body, refused);
      await sent;
      fixture.detectChanges();
      expect(chip(root)).toBeNull();
      expect(root.textContent).toContain('только кнопкой');
    });

    it('hides the chip and its hint while the owner’s button answer is held, and brings them back on undo', () => {
      const { fixture, root, store, field } = withDecision();
      expect(chip(root)).not.toBeNull();
      store.answer(DECISION, 'confirm');
      fixture.detectChanges();
      expect(chip(root)).toBeNull();
      expect(root.querySelector('[data-testid="chat-confirm-chip-hint"]')).toBeNull();
      expect(root.querySelector('[data-testid="chat-confirm-chip-gone"]')).toBeNull();
      expect(field.getAttribute('aria-describedby') ?? '').not.toContain('-chip');
      expect(fixture.componentInstance.chipActionId()).toBeNull();
      store.undoHeld(DECISION.id);
      fixture.detectChanges();
      expect(chip(root)).not.toBeNull();
    });

    it('says nothing when the owner’s own button closed the card', async () => {
      const { fixture, root, store, http } = withDecision();
      const answered = store.tap(DECISION.id, 'confirm');
      http
        .expectOne((request) => request.url.endsWith('/confirm'))
        .flush({ ...DECISION, state: 'executed', decision: null, changedAt: '2026-11-30T10:45:00.000Z' });
      await answered;
      fixture.detectChanges();
      expect(store.newestOpenProposal()).toBeNull();
      expect(chip(root)).toBeNull();
      expect(root.querySelector('[data-testid="chat-confirm-chip-gone"]')).toBeNull();
    });

    it('still says so when the button answer failed and the card was then replaced', async () => {
      const { fixture, root, store, http } = withDecision();
      const answered = store.tap(DECISION.id, 'confirm');
      http
        .expectOne((request) => request.url.endsWith('/confirm'))
        .error(new ProgressEvent('error'), { status: 0 });
      await answered;
      fixture.detectChanges();
      expect(chip(root)).not.toBeNull();
      store.messages.update((held) => [
        ...held,
        pmMessageFixture({ id: CHAT_FIXTURE_IDS.fourth, action: NEWER }),
      ]);
      fixture.detectChanges();
      expect(root.querySelector('[data-testid="chat-confirm-chip-gone"]')).not.toBeNull();
    });

    it('never moves to a newer card: the chip goes, a line says so, and a «да» then confirms nothing', async () => {
      const { fixture, root, type, http, store } = withCard();
      type('да');
      store.messages.update((held) => [
        ...held,
        pmMessageFixture({ id: CHAT_FIXTURE_IDS.fourth, action: NEWER }),
      ]);
      fixture.detectChanges();
      expect(chip(root)).toBeNull();
      expect(root.querySelector('[data-testid="chat-confirm-chip-gone"]')).not.toBeNull();
      void fixture.componentInstance.send();
      expect(http.expectOne(URL).request.body).not.toHaveProperty('confirms');
    });

    describe('a card that replaces the chip’s card (PR #1590)', () => {
      // The same kind, target and title: the chip would read exactly the same on it.
      const REPLACING = chatActionFixture({
        id: CHAT_FIXTURE_IDS.otherAction,
        messageId: CHAT_FIXTURE_IDS.fourth,
      });
      const gone = (root: HTMLElement) => root.querySelector('[data-testid="chat-confirm-chip-gone"]');

      function replaced(): ReturnType<typeof setup> {
        const parts = withCard();
        parts.store.messages.set([
          ownerMessageFixture(),
          pmMessageFixture({ action: { ...CARD, state: 'stale', changedAt: '2026-11-30T10:44:00.000Z' } }),
          pmMessageFixture({ id: CHAT_FIXTURE_IDS.fourth, action: REPLACING }),
        ]);
        parts.fixture.detectChanges();
        return parts;
      }

      it('shows the title exactly as written', () => {
        const title = 'Copy {{title}} and {{action}} to $&';
        const parts = setup();
        parts.store.messages.set([
          ownerMessageFixture(),
          pmMessageFixture({ action: chatActionFixture({ text: { title } }) }),
        ]);
        parts.fixture.detectChanges();

        const subject = parts.root.querySelector('[data-testid="chat-confirm-chip-subject"]');
        expect(subject?.textContent?.trim()).toBe(`«${title}»`);
      });

      it('names its card by the PM’s title, isolated for either direction', () => {
        const { root } = withCard();
        const subject = root.querySelector('[data-testid="chat-confirm-chip-subject"]');
        expect(subject?.tagName).toBe('BDI');
        expect(subject?.getAttribute('dir')).toBe('auto');
        expect(subject?.textContent?.trim()).toBe(`«${CARD.text?.title ?? ''}»`);
      });

      it('with an empty field, attaches no chip to the newer card by itself, says so, and a «да» confirms nothing', async () => {
        const { fixture, root, type, http } = replaced();
        expect(chip(root)).toBeNull();
        expect(gone(root)).not.toBeNull();
        // Typing and clearing the field is no act on a card: still no chip.
        type('x');
        type('');
        expect(chip(root)).toBeNull();
        type('да');
        const sent = fixture.componentInstance.send();
        const request = http.expectOne(URL);
        expect(request.request.body).not.toHaveProperty('confirms');
        request.flush(
          {
            message: ownerMessageFixture({ id: CHAT_FIXTURE_IDS.third, body: 'да' }),
            status: chatStatusFixture(),
          },
          { status: 201, statusText: 'Created' },
        );
        await sent;
      });

      it('puts the chip on the newer card only by the owner’s own act on it, and then «да» confirms that card', () => {
        const { fixture, root, type, http, field } = replaced();
        const composer = fixture.componentInstance;
        expect(composer.canAttachChipTo(CARD)).toBe(false);
        expect(composer.canAttachChipTo(REPLACING)).toBe(true);
        composer.attachChip(REPLACING);
        fixture.detectChanges();
        expect(composer.chipActionId()).toBe(REPLACING.id);
        expect(gone(root)).toBeNull();
        expect(document.activeElement).toBe(field);
        type('да');
        void composer.send();
        expect(http.expectOne(URL).request.body).toMatchObject({ body: 'да', confirms: REPLACING.id });
      });

      it('re-checks the chip at send: one whose card is no longer the newest sends nothing at all', () => {
        const { fixture, root, store, type, http, drafts } = withCard();
        type('да');
        // The newer card lands between the last render and the tap on Send.
        store.messages.update((held) => [
          ...held,
          pmMessageFixture({ id: CHAT_FIXTURE_IDS.fourth, action: REPLACING }),
        ]);
        void fixture.componentInstance.send();
        http.expectNone(URL);
        fixture.detectChanges();
        expect(chip(root)).toBeNull();
        expect(gone(root)).not.toBeNull();
        expect(drafts.projects()[SLUG]?.chatDraft).toBe('да');
      });
    });

    it('attaches no chip over the owner’s draft, and none to a card only the console confirms', () => {
      const parts = setup();
      parts.type('мой вопрос');
      parts.store.messages.set([pmMessageFixture({ action: CARD })]);
      parts.fixture.detectChanges();
      expect(chip(parts.root)).toBeNull();
      parts.type('');
      expect(chip(parts.root)).not.toBeNull();

      parts.store.messages.set([
        pmMessageFixture({ action: CARD }),
        pmMessageFixture({
          id: CHAT_FIXTURE_IDS.fourth,
          action: { ...NEWER, kind: 'item.close', confirmWith: 'console' },
        }),
      ]);
      parts.fixture.detectChanges();
      expect(chip(parts.root)).toBeNull();
    });

    it('removes the chip with its ×, for good, and keeps focus in the field', () => {
      const { fixture, root, field } = withCard();
      (root.querySelector('[data-testid="chat-confirm-chip-remove"]') as HTMLButtonElement).click();
      fixture.detectChanges();
      expect(chip(root)).toBeNull();
      expect(document.activeElement).toBe(field);
    });

    it('keeps the text and says why when the thread’s Retry of a «да» is refused, never taking it as landed (#1590)', async () => {
      const { fixture, root, type, http, drafts, store } = withCard();
      type('да');
      const sent = fixture.componentInstance.send();
      http.expectOne(URL).flush({}, { status: 500, statusText: 'Server Error' });
      await sent;
      fixture.detectChanges();
      const [failed] = store.pending();
      expect(failed?.state).toBe('failed');

      // The card closes meanwhile; the owner taps Retry on the not-sent row, and the Worker refuses it.
      const retried = store.retry(failed?.clientKey ?? '');
      const { body, ...init } = problem(409, 'chat-action-stale');
      http.expectOne(URL).flush(body, init);
      const reread = await vi.waitFor(() =>
        http.expectOne((request) => request.url.endsWith('/chat/actions')),
      );
      reread.flush({ actions: [], latestChangeAt: null });
      await retried;
      fixture.detectChanges();
      expect(store.pending()).toEqual([]);
      expect(drafts.projects()[SLUG]?.chatDraft).toBe('да');
      const error = root.querySelector('[data-testid="chat-send-error"]');
      expect(error?.textContent).toContain('Ничего не сделано');
      expect(error?.textContent).toContain('текст остался в поле');
      expect(chip(root)).toBeNull();
    });

    it('keeps the text and says why when the card is closed by the time the «да» arrives', async () => {
      const { fixture, root, type, http, drafts, store } = withCard();
      type('да');
      const sent = fixture.componentInstance.send();
      const { body, ...init } = problem(409, 'chat-action-stale');
      http.expectOne(URL).flush(body, init);
      // The refusal brings the card up to date before the send answers.
      const reread = await vi.waitFor(() =>
        http.expectOne((request) => request.url.endsWith('/chat/actions')),
      );
      reread.flush({ actions: [], latestChangeAt: null });
      await sent;
      fixture.detectChanges();
      expect(drafts.projects()[SLUG]?.chatDraft).toBe('да');
      expect(store.pending()).toEqual([]);
      const error = root.querySelector('[data-testid="chat-send-error"]');
      expect(error?.textContent).toContain('Ничего не сделано');
      expect(error?.textContent).toContain('текст остался в поле');
      expect(chip(root)).toBeNull();
    });
  });

  describe('with files (#1555)', () => {
    const FILES_URL = `/api/v1/projects/${SLUG}/attachments`;
    const PHOTO = attachmentFixture({ mediaType: 'image/png' });

    async function settle({ fixture }: Pick<ReturnType<typeof setup>, 'fixture'>): Promise<void> {
      await new Promise((resolve) => setTimeout(resolve, 5));
      fixture.detectChanges();
    }

    async function withFiles() {
      const kit = setup();
      kit.http.expectOne(`${FILES_URL}/limits`).flush(LIMITS_FIXTURE);
      await settle(kit);
      const pick = async (name = 'photo.png') => {
        const input = kit.root.querySelector<HTMLInputElement>('[data-testid="attach-input"]');
        const file = new File(['photo'], name, { type: 'image/png' });
        Object.defineProperty(input, 'files', { configurable: true, value: [file] });
        input?.dispatchEvent(new Event('change'));
        await settle(kit);
      };
      const finish = async (attachment = PHOTO) => {
        kit.http
          .expectOne(FILES_URL)
          .flush(uploadFixture({ id: attachment.id }), { status: 201, statusText: 'Created' });
        await settle(kit);
        kit.http.expectOne(`${FILES_URL}/${attachment.id}/parts/1`).flush({ n: 1, etag: 'e' });
        await settle(kit);
        kit.http.expectOne(`${FILES_URL}/${attachment.id}/complete`).flush(attachment);
        await settle(kit);
      };
      const rows = () => kit.root.querySelectorAll('[data-testid="attach-row"]').length;
      const has = (id: string) => kit.root.querySelector(`[data-testid="${id}"]`) !== null;
      return { ...kit, pick, finish, rows, has };
    }

    const stored = (request: { flush: (body: object, options: object) => void }, body: string) =>
      request.flush(
        {
          message: ownerMessageFixture({ body, attachments: [{ ...PHOTO, frames: [] }] }),
          status: chatStatusFixture(),
        },
        { status: 201, statusText: 'Created' },
      );

    afterEach(() => vi.useRealTimers());

    it('waits for the upload, then sends the file alone and empties the field', async () => {
      const kit = await withFiles();
      await kit.pick();
      const sent = kit.fixture.componentInstance.send();
      await settle(kit);
      expect(kit.has('chat-files-waiting')).toBe(true);
      kit.http.expectNone(URL);
      await kit.finish();
      const request = kit.http.expectOne(URL);
      expect(request.request.body).toMatchObject({ body: '', attachments: [PHOTO.id] });
      expect(kit.store.pending()[0]?.files).toEqual([PHOTO]);
      stored(request, '[files]');
      await sent;
      await settle(kit);
      expect(kit.rows()).toBe(0);
      expect(kit.has('chat-files-waiting')).toBe(false);
      expect(kit.store.messages()).toHaveLength(1);
    });

    it('repeats a dropped send with the same files and key, and empties the field when the row’s Retry lands', async () => {
      const kit = await withFiles();
      await kit.pick();
      await kit.finish();
      kit.type('See this');
      const first = kit.fixture.componentInstance.send();
      const dropped = kit.http.expectOne(URL);
      dropped.error(new ProgressEvent('error'), { status: 0 });
      await first;
      const key = (dropped.request.body as { clientKey: string }).clientKey;
      const retried = kit.store.retry(key);
      const second = kit.http.expectOne(URL);
      expect(second.request.body).toEqual({ body: 'See this', clientKey: key, attachments: [PHOTO.id] });
      stored(second, 'See this');
      await retried;
      await settle(kit);
      expect(kit.rows()).toBe(0);
      expect(kit.field.value).toBe('');
      // The file belongs to the message now: leaving the chat deletes nothing.
      kit.fixture.destroy();
      kit.http.expectNone(`${FILES_URL}/${PHOTO.id}`);
    });

    const SECOND = attachmentFixture({ id: '01KD0000000000000000000002', mediaType: 'image/png' });

    /** A send with the photo that got no answer; the owner then adds a second file. */
    async function dropThenAdd(text = 'See this') {
      const kit = await withFiles();
      await kit.pick();
      await kit.finish();
      kit.type(text);
      const first = kit.fixture.componentInstance.send();
      const dropped = kit.http.expectOne(URL);
      dropped.error(new ProgressEvent('error'), { status: 0 });
      await first;
      await kit.pick('second.png');
      await kit.finish(SECOND);
      return { ...kit, key: (dropped.request.body as { clientKey: string }).clientKey };
    }

    it.each(['See this', 'And this'])(
      'keeps only the file not sent yet when the row’s Retry lands after the owner went on (%s)',
      async (text) => {
        const kit = await dropThenAdd();
        kit.type(text);
        const retried = kit.store.retry(kit.key);
        stored(kit.http.expectOne(URL), 'See this');
        await retried;
        await settle(kit);
        expect(kit.rows()).toBe(1);
        expect(kit.field.value).toBe(text);
        const next = kit.fixture.componentInstance.send();
        const request = kit.http.expectOne(URL);
        expect(request.request.body).toMatchObject({ body: text, attachments: [SECOND.id] });
        stored(request, text);
        await next;
      },
    );

    it('asks again only for the files of the refused Retry, and deletes none a later send may hold', async () => {
      const kit = await dropThenAdd();
      const second = kit.fixture.componentInstance.send();
      kit.http.expectOne(URL).error(new ProgressEvent('error'), { status: 0 });
      await second;
      const retried = kit.store.retry(kit.key);
      const refusal = problem(404, 'attachment-not-found');
      kit.http.expectOne(URL).flush(refusal.body, refusal);
      await retried;
      await settle(kit);
      const states = [...kit.root.querySelectorAll('[data-testid="attach-row"]')].map((row) =>
        row.getAttribute('data-state'),
      );
      expect(states).toEqual(['failed', 'ready']);
      expect(kit.root.querySelector('[data-testid="attach-notice"]')?.textContent).toContain(
        'Один из файлов удалён или уже отправлен',
      );
      kit.fixture.destroy();
      kit.http.expectNone((request) => request.method === 'DELETE');
    });

    const REFUSED = problem(409, 'attachment-not-linkable');
    const sendError = (root: HTMLElement) =>
      root.querySelector('[data-testid="chat-send-error"]')?.textContent?.trim();

    it.each([
      [
        'by its first words',
        'See this',
        'Сообщение «\u2068See this\u2069» не отправлено: его файлы удалены или уже отправлены',
      ],
      [
        'by none when they show nothing',
        '\u200b\u2060',
        'Сообщение не отправлено: его файлы удалены или уже отправлены',
      ],
    ])(
      'names the refused earlier message %s when its file is no longer in the field',
      async (_, text, line) => {
        const kit = await dropThenAdd(text);
        kit.type('And this');
        kit.root.querySelector<HTMLElement>('[data-testid="attach-remove"]')?.click();
        await settle(kit);
        const retried = kit.store.retry(kit.key);
        kit.http.expectOne(URL).flush(REFUSED.body, REFUSED);
        await retried;
        await settle(kit);
        expect(kit.rows()).toBe(1);
        expect(kit.has('attach-retry')).toBe(false);
        expect(sendError(kit.root)).toBe(line);
      },
    );

    it('says why its own send was refused when an earlier one took the files meanwhile', async () => {
      const kit = await withFiles();
      const announced = vi.spyOn(TestBed.inject(LiveAnnouncer), 'announce');
      await kit.pick();
      await kit.finish();
      kit.type('See this');
      const first = kit.fixture.componentInstance.send();
      const dropped = kit.http.expectOne(URL);
      dropped.error(new ProgressEvent('error'), { status: 0 });
      await first;
      kit.type('And this');
      const second = kit.fixture.componentInstance.send();
      const own = kit.http.expectOne(URL);
      const retried = kit.store.retry((dropped.request.body as { clientKey: string }).clientKey);
      stored(kit.http.expectOne(URL), 'See this');
      await retried;
      await settle(kit);
      own.flush(REFUSED.body, REFUSED);
      await second;
      await settle(kit);
      expect(kit.field.value).toBe('And this');
      expect(sendError(kit.root)).toBe('Сообщение не отправлено: его файлы удалены или уже отправлены');
      expect(announced.mock.calls.flat()).not.toContain(
        'Один из файлов не загрузился. Повторите загрузку или уберите его',
      );
      // The text goes again as a message of its own, without the files.
      const third = kit.fixture.componentInstance.send();
      const again = kit.http.expectOne(URL);
      expect(again.request.body).toMatchObject({ body: 'And this' });
      expect(again.request.body).not.toHaveProperty('attachments');
      stored(again, 'And this');
      await third;
    });

    it.each(['stored', 'refused'])(
      'leaves the next project’s files, text and errors alone when a send of the last one ends as %s',
      async (outcome) => {
        const kit = await dropThenAdd();
        kit.type('And this');
        const retried = kit.store.retry(kit.key);
        const late = kit.http.expectOne(URL);

        // The switch keeps the files in the field and uploads them again, now into the project it leads to.
        const other = 'other-project';
        kit.store.watch(other)();
        kit.fixture.componentRef.setInput('slug', other);
        kit.fixture.detectChanges();
        kit.http.expectOne(`/api/v1/projects/${other}/attachments/limits`).flush(LIMITS_FIXTURE);
        await settle(kit);
        kit.type('For the other project');
        expect(kit.rows()).toBe(2);
        expect(kit.http.match(`/api/v1/projects/${other}/attachments`)).toHaveLength(2);

        if (outcome === 'stored') {
          stored(late, 'See this');
        } else {
          late.flush(REFUSED.body, REFUSED);
        }
        await retried;
        await settle(kit);

        expect(kit.rows()).toBe(2);
        expect(kit.has('attach-retry')).toBe(false);
        expect(kit.has('attach-notice')).toBe(false);
        expect(kit.has('chat-send-error')).toBe(false);
        expect(kit.drafts.projects()[other]?.chatDraft).toBe('For the other project');
      },
    );

    it('drops the earlier error once a refused Retry marks the files themselves', async () => {
      const kit = await dropThenAdd();
      const second = kit.fixture.componentInstance.send();
      kit.http.expectOne(URL).error(new ProgressEvent('error'), { status: 0 });
      await second;
      await settle(kit);
      expect(kit.has('chat-send-error')).toBe(true);
      const retried = kit.store.retry(kit.key);
      kit.http.expectOne(URL).flush(REFUSED.body, REFUSED);
      await retried;
      await settle(kit);
      expect(kit.has('attach-notice')).toBe(true);
      expect(kit.has('chat-send-error')).toBe(false);
    });

    it.each(['attachment-not-found', 'attachment-not-linkable'])(
      'keeps the text and asks for the file again on %s, leaving no unsent row',
      async (slug) => {
        const kit = await withFiles();
        await kit.pick();
        await kit.finish();
        kit.type('See this');
        const sent = kit.fixture.componentInstance.send();
        const refusal = problem(slug === 'attachment-not-found' ? 404 : 409, slug);
        kit.http.expectOne(URL).flush(refusal.body, refusal);
        await sent;
        await settle(kit);
        expect(kit.field.value).toBe('See this');
        expect(kit.store.pending()).toEqual([]);
        expect(kit.has('attach-retry')).toBe(true);
        expect(kit.has('chat-send-error')).toBe(false);
      },
    );

    it('never confirms the chip’s card with files, and says so', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-30T10:45:00.000Z'));
      const kit = await withFiles();
      kit.store.messages.set([pmMessageFixture({ action: chatActionFixture() })]);
      await settle(kit);
      expect(kit.has('chat-confirm-chip')).toBe(true);
      expect(kit.has('chat-files-note')).toBe(false);
      await kit.pick();
      await kit.finish();
      kit.type('да');
      expect(kit.has('chat-files-note')).toBe(true);
      const sent = kit.fixture.componentInstance.send();
      const request = kit.http.expectOne(URL);
      expect(request.request.body).not.toHaveProperty('confirms');
      expect(request.request.body).toMatchObject({ body: 'да', attachments: [PHOTO.id] });
      stored(request, 'да');
      await sent;
    });

    it('says a command word with files is not a command', async () => {
      const kit = await withFiles();
      kit.type('пауза');
      expect(kit.has('chat-files-note')).toBe(false);
      await kit.pick();
      expect(kit.has('chat-files-note')).toBe(true);
    });

    it('sends nothing over a refused file, and says what to do about it', async () => {
      const kit = await withFiles();
      await kit.pick();
      await kit.finish();
      await kit.pick('second.png');
      expect(kit.root.querySelector('[data-testid="attach-count"]')?.textContent?.trim()).toBe('Файлов: 2');
      const refusal = problem(409, 'attachment-quota');
      kit.http.expectOne(FILES_URL).flush(refusal.body, refusal);
      await settle(kit);
      kit.type('See this');
      await kit.fixture.componentInstance.send();
      await settle(kit);
      kit.http.expectNone(URL);
      expect(kit.store.pending()).toEqual([]);
      expect(kit.has('attach-reason')).toBe(true);
      expect(kit.root.querySelector('[data-testid="attach-notice"]')?.textContent).toContain(
        'Один из файлов не загрузился',
      );
      expect(kit.rows()).toBe(2);
    });

    it('sends nothing when a file is refused while Send waits for it', async () => {
      const kit = await withFiles();
      kit.type('See this');
      await kit.pick();
      const sent = kit.fixture.componentInstance.send();
      await settle(kit);
      expect(kit.has('chat-files-waiting')).toBe(true);
      const refusal = problem(409, 'attachment-quota');
      kit.http.expectOne(FILES_URL).flush(refusal.body, refusal);
      await sent;
      await settle(kit);
      kit.http.expectNone(URL);
      expect(kit.has('chat-files-waiting')).toBe(false);
      expect(kit.has('attach-notice')).toBe(true);
      expect(kit.root.querySelector<HTMLTextAreaElement>('[data-testid="chat-field"]')?.value).toBe(
        'See this',
      );
    });
  });
});
