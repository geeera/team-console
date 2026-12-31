import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationRef, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { attachmentFixture } from '@console/entities/attachment';
import {
  CHAT_FIXTURE_IDS,
  chatActionFixture,
  chatActionUrl,
  chatDecisionFixture,
  chatStatusFixture,
  ChatStore,
  chatStatusUrl,
  chatWakeUrl,
  ownerMessageFixture,
  pmMessageFixture,
  projectChatUrl,
} from '@console/entities/chat';
import { AttachmentViewer } from '@console/features/attachment-viewer';
import { TeamCommands } from '@console/features/team-commands';
import { provideConsoleI18n } from '@console/shared/i18n';
import {
  memoryPersistedStateStorage,
  PERSISTED_STATE_STORAGE,
  PersistedStateStore,
} from '@console/shared/persisted-state';
import { PROBLEM_TYPE_PREFIX, type ChatStatusDto } from '@shared/contracts';
import type { ChatSuggestionAction } from './chat-suggestions';
import { ChatThread } from './chat-thread';

const SLUG = 'team-console';
const CHAT = projectChatUrl(SLUG);
const STATUS = chatStatusUrl(SLUG);

@Component({
  imports: [ChatThread],
  template: `<tc-chat-thread
    [slug]="slug()"
    name="Team Console"
    [canWrite]="canWrite()"
    [suggestionAction]="suggestionAction()"
    [takesCommandWords]="takesCommandWords()"
    (teamChanged)="teamChanges = teamChanges + 1"
  />`,
})
class Host {
  readonly slug = signal(SLUG);
  readonly canWrite = signal(true);
  readonly suggestionAction = signal<ChatSuggestionAction>('fill');
  readonly takesCommandWords = signal(true);
  teamChanges = 0;
}

/** The sentinel observer, driven by the case: `reach()` says the top came into view. */
class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  readonly observed: Element[] = [];
  disconnected = false;
  constructor(
    private readonly callback: IntersectionObserverCallback,
    readonly options?: IntersectionObserverInit,
  ) {
    FakeIntersectionObserver.instances.push(this);
  }
  observe(element: Element): void {
    this.observed.push(element);
  }
  disconnect(): void {
    this.observed.length = 0;
    this.disconnected = true;
  }
  unobserve(): void {
    return;
  }
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
  reach(): void {
    this.callback(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
  /** Says where `target` now ends against the area's bottom (the composer's top edge), as the browser would. */
  place(target: Element, bottom: number, freeBottom: number): void {
    this.callback(
      [
        {
          target,
          isIntersecting: true,
          boundingClientRect: DOMRect.fromRect({ x: 0, y: bottom - 40, width: 100, height: 40 }),
          rootBounds: DOMRect.fromRect({ x: 0, y: -1_000_000, width: 400, height: 1_000_000 + freeBottom }),
        } as IntersectionObserverEntry,
      ],
      this as unknown as IntersectionObserver,
    );
  }
}

/** The composer's size observer, driven by the case: `resize(h)` says the composer is now `h` pixels tall. */
class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly observed: Element[] = [];
  disconnected = false;
  constructor(private readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }
  observe(element: Element): void {
    this.observed.push(element);
  }
  unobserve(): void {
    return;
  }
  disconnect(): void {
    this.disconnected = true;
  }
  resize(height: number): void {
    this.callback([{ contentRect: { height } } as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
}

describe('ChatThread', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    FakeIntersectionObserver.instances = [];
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
    FakeResizeObserver.instances = [];
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    TestBed.configureTestingModule({
      imports: [Host],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideConsoleI18n(),
        provideRouter([]),
        { provide: PERSISTED_STATE_STORAGE, useValue: memoryPersistedStateStorage() },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function render() {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const settle = async (): Promise<void> => {
      await fixture.whenStable();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    return { fixture, root, settle, host: fixture.componentInstance };
  }

  const rows = (root: HTMLElement): string[] =>
    [...root.querySelectorAll<HTMLElement>('[data-message-id]')].map((row) => row.dataset['messageId'] ?? '');

  describe('a composer that grows (#1553: the chip, a longer draft, an error line)', () => {
    async function opened() {
      const scrollTo = vi.fn();
      Object.defineProperty(document.documentElement, 'scrollTo', { value: scrollTo, configurable: true });
      const view = await render();
      http
        .expectOne((r) => r.url === CHAT)
        .flush({ messages: [pmMessageFixture(), ownerMessageFixture()], nextCursor: null });
      http.expectOne(STATUS).flush(chatStatusFixture());
      await view.settle();
      const box = view.root.querySelector('.thread__composer');
      const observer = FakeResizeObserver.instances.find((candidate) =>
        candidate.observed.includes(box as Element),
      );
      expect(observer).toBeDefined();
      observer?.resize(120);
      scrollTo.mockClear();
      return { ...view, observer, scrollTo };
    }

    afterEach(() => {
      Reflect.deleteProperty(document.documentElement, 'scrollTo');
    });

    it('keeps a reader at the end at the end, so the newest row stays above it', async () => {
      const { observer, scrollTo, fixture } = await opened();
      observer?.resize(260);
      expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: document.documentElement.scrollHeight });
      // Shrinking, or the same height again, never scrolls: only growth can cover the newest row.
      observer?.resize(200);
      observer?.resize(200);
      expect(scrollTo).toHaveBeenCalledOnce();

      fixture.destroy();
      expect(observer?.disconnected).toBe(true);
    });

    it('keeps a reader at the end there when the turn’s line comes or grows under the rows after the opening', async () => {
      const { scrollTo, root } = await opened();
      const tail = root.querySelector('tc-chat-wake')?.parentElement;
      const observer = FakeResizeObserver.instances.find((candidate) =>
        candidate.observed.includes(tail as Element),
      );
      observer?.resize(20);
      observer?.resize(116);
      expect(scrollTo).toHaveBeenCalledTimes(2);

      vi.spyOn(root.querySelector('.thread__end') as HTMLElement, 'getBoundingClientRect').mockReturnValue(
        DOMRect.fromRect({ x: 0, y: window.innerHeight + 2000, width: 1, height: 1 }),
      );
      observer?.resize(200);
      expect(scrollTo).toHaveBeenCalledTimes(2);
    });

    it('leaves a reader who scrolled up where they are', async () => {
      const { observer, scrollTo, root } = await opened();
      const end = root.querySelector<HTMLElement>('.thread__end');
      vi.spyOn(end as HTMLElement, 'getBoundingClientRect').mockReturnValue(
        DOMRect.fromRect({ x: 0, y: window.innerHeight + 2000, width: 1, height: 1 }),
      );
      observer?.resize(260);
      expect(scrollTo).not.toHaveBeenCalled();
    });
  });

  describe('where it opens (#1643)', () => {
    const END = 5000;
    let rowHeight = 0;
    let scrollTo: ReturnType<typeof vi.fn>;
    let rowHeights: { mockRestore: () => void } | null = null;
    let attached: HTMLElement | null = null;

    beforeEach(() => {
      rowHeight = 0;
      scrollTo = vi.fn();
      const page = document.documentElement;
      Object.defineProperty(page, 'scrollTo', { value: scrollTo, configurable: true });
      Object.defineProperty(page, 'scrollHeight', { value: END, configurable: true });
      Object.defineProperty(page, 'clientHeight', { value: 900, configurable: true });
      rowHeights = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
        this: HTMLElement,
      ) {
        return this.dataset['messageId'] === undefined ? 0 : rowHeight;
      });
    });

    afterEach(() => {
      for (const property of ['scrollTo', 'scrollHeight', 'clientHeight']) {
        Reflect.deleteProperty(document.documentElement, property);
      }
      rowHeights?.mockRestore();
      rowHeights = null;
      attached?.remove();
      attached = null;
    });

    async function opened() {
      const view = await render();
      http
        .expectOne((r) => r.url === CHAT)
        .flush({ messages: [ownerMessageFixture(), pmMessageFixture()], nextCursor: null });
      http.expectOne(STATUS).flush(chatStatusFixture());
      await view.settle();
      expect(scrollTo).toHaveBeenLastCalledWith({ top: END });
      /** The newest row's prose arrives and makes it `height` pixels tall. */
      const proseArrives = async (height: number): Promise<void> => {
        scrollTo.mockClear();
        rowHeight = height;
        view.fixture.debugElement.queryAll(By.css('tc-chat-message')).at(-1)?.triggerEventHandler('rendered');
        await view.settle();
      };
      return { ...view, proseArrives };
    }

    it('starts a tall newest reply at its first line once its prose has a height', async () => {
      const { proseArrives } = await opened();
      await proseArrives(2000);
      expect(scrollTo).toHaveBeenLastCalledWith({ top: 0 });
      expect(scrollTo).not.toHaveBeenCalledWith({ top: END });
    });

    it('places a tall reply by where it rests, not where it is drawn while it still rises (#1644)', async () => {
      const { proseArrives, root } = await opened();
      const row = root.querySelectorAll<HTMLElement>('[data-message-id]')[1] as HTMLElement;
      const style = window.getComputedStyle.bind(window);
      vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
        const computed = style(element, pseudo);
        return element === row
          ? (new Proxy(computed, {
              get: (target, key) =>
                key === 'transform' ? 'matrix(1, 0, 0, 1, 0, 18)' : (Reflect.get(target, key) as unknown),
            }) as CSSStyleDeclaration)
          : computed;
      });
      vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(
        DOMRect.fromRect({ x: 0, y: 418, width: 600, height: 2000 }),
      );
      await proseArrives(2000);
      expect(scrollTo).toHaveBeenLastCalledWith({ top: 400 });
    });

    it('stays at the end for a reply that fits', async () => {
      const { proseArrives } = await opened();
      await proseArrives(200);
      expect(scrollTo).not.toHaveBeenCalled();
    });

    it('leaves the thread where the owner scrolled it, however soon the prose arrives', async () => {
      const { root, proseArrives } = await opened();
      document.body.append(root);
      attached = root;
      root.dispatchEvent(new Event('wheel', { bubbles: true }));
      await proseArrives(2000);
      expect(scrollTo).not.toHaveBeenCalled();
    });
  });

  describe('motion and states (#1644)', () => {
    // After every row the thread opened with: ids ascend.
    const REPLY = '01M6YSNJ00000000000000C005';
    let scrollTo: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      scrollTo = vi.fn();
      Object.defineProperty(document.documentElement, 'scrollTo', { value: scrollTo, configurable: true });
    });

    afterEach(() => {
      Reflect.deleteProperty(document.documentElement, 'scrollTo');
    });

    async function opened(wake: Partial<ChatStatusDto> = {}) {
      const view = await render();
      http
        .expectOne((r) => r.url === CHAT)
        .flush({
          messages: [pmMessageFixture(), ownerMessageFixture({ id: CHAT_FIXTURE_IDS.fourth })],
          nextCursor: null,
        });
      http.expectOne(STATUS).flush(chatStatusFixture(wake));
      await view.settle();
      const store = view.fixture.debugElement.query(By.directive(ChatThread)).injector.get(ChatStore);
      const announced = (): string =>
        view.root.querySelector('[data-testid="chat-announce"]')?.textContent?.trim() ?? '';
      /** The reader scrolls up: the end of the thread is far below the window. */
      const scrollUp = (): void => {
        const end = view.root.querySelector<HTMLElement>('.thread__end');
        vi.spyOn(end as HTMLElement, 'getBoundingClientRect').mockReturnValue(
          DOMRect.fromRect({ x: 0, y: window.innerHeight + 2000, width: 1, height: 1 }),
        );
      };
      /** The PM's reply lands in the thread, as the tail after a status read brings it. */
      const replyArrives = async (): Promise<void> => {
        store.wake.set(chatStatusFixture({ latestMessageId: REPLY }));
        store.messages.update((held) => [...held, pmMessageFixture({ id: REPLY, body: 'All on track.' })]);
        await view.settle();
      };
      scrollTo.mockClear();
      return { ...view, store, announced, scrollUp, replyArrives };
    }

    const rowOf = (root: HTMLElement, id: string): HTMLElement | null =>
      root.querySelector<HTMLElement>(`[data-message-id="${id}"]`);

    it('lets a reply arriving under a reader at the end rise into place; the rows it opened with stay still', async () => {
      const { root, replyArrives, announced } = await opened();
      expect(root.querySelectorAll('.thread__row.m-rise')).toHaveLength(0);
      await replyArrives();
      expect(rowOf(root, REPLY)?.classList).toContain('m-rise');
      expect(rowOf(root, CHAT_FIXTURE_IDS.second)?.classList).not.toContain('m-rise');
      expect(scrollTo).toHaveBeenCalled();
      expect(root.querySelector('[data-testid="chat-new-reply"]')).toBeNull();
      expect(announced()).toBe('PM ответил.');
    });

    it('a sent message rises into place', async () => {
      const { root, settle } = await opened();
      const field = root.querySelector('[data-testid="chat-field"]') as HTMLTextAreaElement;
      field.value = 'Is the demo on Friday?';
      field.dispatchEvent(new Event('input'));
      (root.querySelector('[data-testid="chat-send"]') as HTMLButtonElement).click();
      await settle();
      expect(root.querySelector('[data-testid="chat-pending"]')?.classList).toContain('m-rise');
      http.expectOne(CHAT).flush(
        {
          message: ownerMessageFixture({ id: REPLY }),
          status: chatStatusFixture({ wake: 'queued', pending: 1 }),
        },
        { status: 201, statusText: 'Created' },
      );
      await settle();
      // The stored row that replaces it does not rise a second time.
      expect(rowOf(root, REPLY)?.classList).not.toContain('m-rise');
    });

    it('moves nothing for a reply while the reader is scrolled up, and offers «Новый ответ» above the composer', async () => {
      const { root, scrollUp, replyArrives, announced } = await opened();
      scrollUp();
      await replyArrives();
      expect(scrollTo).not.toHaveBeenCalled();
      expect(rowOf(root, REPLY)?.classList).not.toContain('m-rise');
      const button = root.querySelector<HTMLButtonElement>('[data-testid="chat-new-reply"]');
      expect(button?.textContent?.trim()).toBe('Новый ответ');
      expect(button?.tagName).toBe('BUTTON');
      // In the composer's band, before the field: it covers no text.
      const band = root.querySelector('.thread__composer');
      expect(band?.contains(button as Node)).toBe(true);
      expect(
        (button as Node).compareDocumentPosition(root.querySelector('tc-send-message') as Node) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(announced()).toBe('PM ответил. Кнопка «Новый ответ» внизу ведёт к ответу.');
    });

    it('«Новый ответ» brings the reader to the reply’s first line, moves focus there and goes away', async () => {
      const { root, scrollUp, replyArrives, settle, fixture } = await opened();
      document.body.append(root);
      onTestFinished(() => root.remove());
      scrollUp();
      await replyArrives();
      const reply = rowOf(root, REPLY) as HTMLElement;
      vi.spyOn(reply, 'getBoundingClientRect').mockReturnValue(
        DOMRect.fromRect({ x: 0, y: 2400, width: 600, height: 300 }),
      );
      const scrollTop = vi.spyOn(document.documentElement, 'scrollTop', 'get').mockReturnValue(1000);
      const tapGuard = fixture.debugElement.query(By.directive(ChatThread)).componentInstance as {
        scrollEpoch: () => number;
      };
      const epoch = tapGuard.scrollEpoch();
      root.querySelector<HTMLButtonElement>('[data-testid="chat-new-reply"]')?.click();
      await settle();
      // Its top in the page (2400 on screen + 1000 scrolled) less the row's scroll margin (none in a spec).
      expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 3400 });
      expect(tapGuard.scrollEpoch()).toBeGreaterThan(epoch);
      expect(document.activeElement).toBe(reply);
      expect(root.querySelector('[data-testid="chat-new-reply"]')).toBeNull();
      scrollTop.mockRestore();
    });

    it('drops «Новый ответ» once the reader reaches the reply on their own', async () => {
      const { root, scrollUp, replyArrives } = await opened();
      scrollUp();
      await replyArrives();
      const reply = rowOf(root, REPLY);
      const watch = FakeIntersectionObserver.instances.find((observer) =>
        observer.observed.includes(reply as Element),
      );
      expect(watch).toBeDefined();
      watch?.reach();
      await Promise.resolve();
      TestBed.inject(ApplicationRef).tick();
      expect(root.querySelector('[data-testid="chat-new-reply"]')).toBeNull();
      expect(scrollTo).not.toHaveBeenCalled();
    });

    /**
     * Real geometry for the end check: the composer band is `band` pixels tall at the window's bottom, and the end
     * marker's top stands `above` pixels over the window's bottom (negative: below it).
     */
    function placeEnd(root: HTMLElement, band: number, above: number): void {
      const box = root.querySelector<HTMLElement>('.thread__composer') as HTMLElement;
      Object.defineProperty(box, 'offsetHeight', { value: band, configurable: true });
      const end = root.querySelector<HTMLElement>('.thread__end') as HTMLElement;
      vi.spyOn(end, 'getBoundingClientRect').mockReturnValue(
        DOMRect.fromRect({ x: 0, y: window.innerHeight - above, width: 1, height: 1 }),
      );
    }

    it('forgets what it said, the new reply and the clock on a switch to another project', async () => {
      const { root, host, settle, scrollUp, replyArrives, announced, fixture } = await opened({
        wake: 'running',
        pending: 1,
        job: { id: CHAT_FIXTURE_IDS.job, state: 'running' },
      });
      scrollUp();
      await replyArrives();
      expect(announced()).not.toBe('');
      expect(root.querySelector('[data-testid="chat-new-reply"]')).not.toBeNull();

      host.slug.set('other-project');
      fixture.detectChanges();
      http
        .expectOne((r) => r.url === projectChatUrl('other-project'))
        .flush({ messages: [ownerMessageFixture()], nextCursor: null });
      http.expectOne(chatStatusUrl('other-project')).flush(chatStatusFixture());
      await settle();
      expect(announced()).toBe('');
      expect(root.querySelector('[data-testid="chat-new-reply"]')).toBeNull();
      expect(root.querySelectorAll('.thread__row.m-rise')).toHaveLength(0);
      const thread = fixture.debugElement.query(By.directive(ChatThread)).componentInstance as {
        turnClock: () => unknown;
      };
      expect(thread.turnClock()).toMatchObject({ jobId: null, runningSince: null, sawStart: true });
    });

    it('notes every reply of one read, one followed by the owner’s row too; «Новый ответ» leads to the first', async () => {
      const { root, store, settle, scrollUp, announced } = await opened();
      scrollUp();
      const second = '01M6YSNJ00000000000000C006';
      const owners = '01M6YSNJ00000000000000C007';
      store.wake.set(chatStatusFixture({ latestMessageId: owners }));
      store.messages.update((held) => [
        ...held,
        pmMessageFixture({ id: REPLY, body: 'First part.' }),
        pmMessageFixture({ id: second, body: 'Second part.' }),
        ownerMessageFixture({ id: owners, body: 'Thanks, one more question.' }),
      ]);
      await settle();
      expect(announced()).toBe('PM ответил. Кнопка «Новый ответ» внизу ведёт к ответу.');
      const first = rowOf(root, REPLY) as HTMLElement;
      const top = vi
        .spyOn(first, 'getBoundingClientRect')
        .mockReturnValue(DOMRect.fromRect({ x: 0, y: 1500, width: 600, height: 100 }));
      root.querySelector<HTMLButtonElement>('[data-testid="chat-new-reply"]')?.click();
      await settle();
      expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 1500 });
      top.mockRestore();
    });

    it('lets every reply of one read rise under a reader at the end', async () => {
      const { root, store, settle } = await opened();
      const second = '01M6YSNJ00000000000000C006';
      store.messages.update((held) => [
        ...held,
        pmMessageFixture({ id: REPLY, body: 'First part.' }),
        pmMessageFixture({ id: second, body: 'Second part.' }),
        ownerMessageFixture({ id: '01M6YSNJ00000000000000C007', body: 'Thanks.' }),
      ]);
      await settle();
      expect(rowOf(root, REPLY)?.classList).toContain('m-rise');
      expect(rowOf(root, second)?.classList).toContain('m-rise');
    });

    it('keeps the working line until the reply is in, so the line gives way to the answer in one change', async () => {
      const { root, store, settle } = await opened({
        wake: 'running',
        pending: 1,
        job: { id: CHAT_FIXTURE_IDS.job, state: 'running' },
      });
      const line = (): string | null | undefined =>
        root.querySelector('tc-chat-wake')?.getAttribute('data-wake');
      expect(line()).toBe('typing');
      // The status says the turn ended with a new message; the tail has not brought it yet.
      store.wake.set(chatStatusFixture({ latestMessageId: REPLY }));
      await settle();
      expect(line()).toBe('typing');
      // The held line keeps its seconds too, so it does not get shorter before the answer.
      expect(root.querySelector('[data-testid="chat-elapsed"]')).not.toBeNull();
      store.messages.update((held) => [...held, pmMessageFixture({ id: REPLY, body: 'All on track.' })]);
      await settle();
      expect(line()).toBe('none');
      expect(root.querySelector(`[data-message-id="${REPLY}"]`)).not.toBeNull();
    });

    it('does not hold the working line when the thread is already past the message the status names', async () => {
      const { root, store, settle } = await opened({
        wake: 'running',
        pending: 1,
        job: { id: CHAT_FIXTURE_IDS.job, state: 'running' },
      });
      store.messages.update((held) => [...held, ownerMessageFixture({ id: REPLY })]);
      store.wake.set(chatStatusFixture({ latestMessageId: CHAT_FIXTURE_IDS.second }));
      await settle();
      expect(root.querySelector('tc-chat-wake')?.getAttribute('data-wake')).toBe('none');
    });

    it('counts a reader scrolled up by less than the composer band as away: a reply moves nothing', async () => {
      const { root, replyArrives } = await opened();
      // The end is inside the window, but under the 120 px composer band.
      placeEnd(root, 120, 60);
      await replyArrives();
      expect(scrollTo).not.toHaveBeenCalled();
      expect(root.querySelector('[data-testid="chat-new-reply"]')).not.toBeNull();
    });

    it('still follows a reader whose end shows just above the composer, give or take a pixel of rounding', async () => {
      const { root, replyArrives } = await opened();
      placeEnd(root, 120, 119);
      await replyArrives();
      expect(scrollTo).toHaveBeenCalled();
      expect(root.querySelector('[data-testid="chat-new-reply"]')).toBeNull();
    });

    it('keeps a reader at the end there while the composer grows over it, and leaves one who scrolled up a little', async () => {
      const { root } = await opened();
      const box = root.querySelector('.thread__composer');
      const observer = FakeResizeObserver.instances.find((candidate) =>
        candidate.observed.includes(box as Element),
      );
      observer?.resize(120);
      scrollTo.mockClear();
      // At the end above the old 120 px band; the band has just grown to 260 and covers the end.
      placeEnd(root, 260, 125);
      observer?.resize(260);
      expect(scrollTo).toHaveBeenCalledOnce();

      scrollTo.mockClear();
      // Scrolled up a little: the end was under the old band already.
      placeEnd(root, 300, 200);
      observer?.resize(300);
      expect(scrollTo).not.toHaveBeenCalled();
    });

    it('takes the thread to its end after the owner’s own send, even scrolled up a little', async () => {
      const { root, settle } = await opened();
      placeEnd(root, 120, 60);
      const field = root.querySelector('[data-testid="chat-field"]') as HTMLTextAreaElement;
      field.value = 'One more thing.';
      field.dispatchEvent(new Event('input'));
      (root.querySelector('[data-testid="chat-send"]') as HTMLButtonElement).click();
      await settle();
      expect(scrollTo).toHaveBeenCalled();
      http.expectOne(CHAT).error(new ProgressEvent('error'), { status: 0 });
      await settle();
    });

    const RUNNING = (): ChatStatusDto =>
      chatStatusFixture({ wake: 'running', pending: 1, job: { id: CHAT_FIXTURE_IDS.job, state: 'running' } });

    it('keeps the line as it was when a status read does not answer, and says nothing, nor again when reads come back', async () => {
      const { root, store, settle, announced } = await opened({
        wake: 'running',
        pending: 1,
        job: { id: CHAT_FIXTURE_IDS.job, state: 'running' },
      });
      const read = store.refreshStatus();
      http.expectOne(STATUS).error(new ProgressEvent('error'), { status: 0 });
      await read;
      await settle();
      expect(announced()).toBe('');
      expect(root.querySelector('tc-chat-wake')?.getAttribute('data-wake')).toBe('typing');
      expect(root.querySelector('[data-testid="chat-wake-retry"]')).toBeNull();

      const again = store.refreshStatus();
      http.expectOne(STATUS).flush(RUNNING());
      await again;
      await settle();
      expect(announced()).toBe('');
    });

    it('still says a refused Retry, as a failure of the turn', async () => {
      const { root, store, settle, announced } = await opened({ wake: 'failed', pending: 1 });
      const retry = store.wakePm();
      http
        .expectOne(chatWakeUrl(SLUG))
        .flush(
          { type: `${PROBLEM_TYPE_PREFIX}rate-limited`, title: 'Too many', status: 429 },
          { status: 429, statusText: 'Too Many Requests' },
        );
      await retry;
      await settle();
      expect(announced()).toBe('PM не ответил. Причина и кнопка «Повторить» — под последним сообщением.');
      expect(root.querySelector('tc-chat-wake')?.getAttribute('data-wake')).toBe('wake-failed');
      expect(root.querySelector('[data-testid="chat-wake-retry"]')).not.toBeNull();
    });

    it('says «started working» once around a second message sent while the PM works', async () => {
      const { root, settle, announced } = await opened({
        wake: 'running',
        pending: 1,
        job: { id: CHAT_FIXTURE_IDS.job, state: 'running' },
      });
      const field = root.querySelector('[data-testid="chat-field"]') as HTMLTextAreaElement;
      field.value = 'And the payment?';
      field.dispatchEvent(new Event('input'));
      (root.querySelector('[data-testid="chat-send"]') as HTMLButtonElement).click();
      await settle();
      expect(announced()).toBe('Сообщение отправляется.');
      http
        .expectOne(CHAT)
        .flush(
          { message: ownerMessageFixture({ id: REPLY }), status: RUNNING() },
          { status: 201, statusText: 'Created' },
        );
      await settle();
      expect(announced()).toBe('Сообщение отправляется.');
    });

    it('does not repeat the composer’s «sent» with «queued» after a send; a delay after it is said', async () => {
      const { root, store, settle, announced } = await opened();
      const field = root.querySelector('[data-testid="chat-field"]') as HTMLTextAreaElement;
      field.value = 'Is the demo on Friday?';
      field.dispatchEvent(new Event('input'));
      (root.querySelector('[data-testid="chat-send"]') as HTMLButtonElement).click();
      await settle();
      http.expectOne(CHAT).flush(
        {
          message: ownerMessageFixture({ id: REPLY }),
          status: chatStatusFixture({ wake: 'queued', pending: 1 }),
        },
        { status: 201, statusText: 'Created' },
      );
      await settle();
      expect(announced()).toBe('Сообщение отправляется.');

      store.wake.set(chatStatusFixture({ wake: 'queued', pending: 1, runnerAvailability: 'offline' }));
      await settle();
      expect(announced()).toBe('Ответ задерживается. Причина написана под последним сообщением.');
    });

    it('offers a member without a composer «Новый ответ» too: it shows, takes them there and goes', async () => {
      const view = await render();
      view.host.canWrite.set(false);
      http
        .expectOne((r) => r.url === CHAT)
        .flush({
          messages: [pmMessageFixture(), ownerMessageFixture({ id: CHAT_FIXTURE_IDS.fourth })],
          nextCursor: null,
        });
      http.expectOne(STATUS).flush(chatStatusFixture());
      await view.settle();
      const store = view.fixture.debugElement.query(By.directive(ChatThread)).injector.get(ChatStore);
      expect(view.root.querySelector('.thread__composer')).toBeNull();
      const end = view.root.querySelector<HTMLElement>('.thread__end') as HTMLElement;
      vi.spyOn(end, 'getBoundingClientRect').mockReturnValue(
        DOMRect.fromRect({ x: 0, y: window.innerHeight + 2000, width: 1, height: 1 }),
      );
      scrollTo.mockClear();
      store.wake.set(chatStatusFixture({ latestMessageId: REPLY }));
      store.messages.update((held) => [...held, pmMessageFixture({ id: REPLY, body: 'All on track.' })]);
      await view.settle();
      expect(scrollTo).not.toHaveBeenCalled();
      const band = view.root.querySelector('.thread__composer');
      expect(band?.classList).toContain('thread__composer--bare');
      expect(view.root.querySelector('[data-testid="chat-field"]')).toBeNull();
      const button = view.root.querySelector<HTMLButtonElement>('[data-testid="chat-new-reply"]');
      expect(button).not.toBeNull();
      button?.click();
      await view.settle();
      expect(scrollTo).toHaveBeenCalledOnce();
      expect(view.root.querySelector('[data-testid="chat-new-reply"]')).toBeNull();
      expect(view.root.querySelector('.thread__composer')).toBeNull();
    });

    it('leaves «PM ответил» as the last word while the job that answered is still running', async () => {
      const { store, settle, announced } = await opened({
        wake: 'running',
        pending: 1,
        job: { id: CHAT_FIXTURE_IDS.job, state: 'running' },
      });
      store.messages.update((held) => [...held, pmMessageFixture({ id: REPLY, body: 'All on track.' })]);
      await settle();
      store.wake.set({ ...RUNNING(), latestMessageId: REPLY });
      await settle();
      expect(announced()).toBe('PM ответил.');
    });

    it('says no failure for a Retry with nothing left to wake', async () => {
      const { store, settle, announced } = await opened({ wake: 'failed', pending: 1 });
      const retry = store.wakePm();
      http
        .expectOne(chatWakeUrl(SLUG))
        .flush(
          { type: `${PROBLEM_TYPE_PREFIX}chat-nothing-pending`, title: 'Nothing pending', status: 409 },
          { status: 409, statusText: 'Conflict' },
        );
      await retry;
      await settle();
      expect(announced()).toBe('');
    });

    it('tells the next turn after an answer, though the last one also worked', async () => {
      const { store, settle, announced, replyArrives } = await opened({
        wake: 'running',
        pending: 1,
        job: { id: CHAT_FIXTURE_IDS.job, state: 'running' },
      });
      await replyArrives();
      expect(announced()).toBe('PM ответил.');
      store.wake.set(
        chatStatusFixture({ wake: 'queued', pending: 1, job: { id: CHAT_FIXTURE_IDS.job, state: 'queued' } }),
      );
      await settle();
      store.wake.set(RUNNING());
      await settle();
      expect(announced()).toBe('PM начал работать над ответом.');
    });

    it('measures the watch on «Новый ответ» again when the composer or the window changes size', async () => {
      const { root, scrollUp, replyArrives } = await opened();
      scrollUp();
      const box = root.querySelector<HTMLElement>('.thread__composer') as HTMLElement;
      Object.defineProperty(box, 'offsetHeight', { value: 120, configurable: true });
      await replyArrives();
      const watching = (): (string | undefined)[] =>
        FakeIntersectionObserver.instances
          .filter(
            (observer) => !observer.disconnected && observer.observed.includes(rowOf(root, REPLY) as Element),
          )
          .map((observer) => observer.options?.rootMargin);
      expect(watching()).toEqual(['0px 0px -120px 0px']);

      Object.defineProperty(box, 'offsetHeight', { value: 180, configurable: true });
      FakeResizeObserver.instances.find((candidate) => candidate.observed.includes(box))?.resize(180);
      expect(watching()).toEqual(['0px 0px -180px 0px']);

      Object.defineProperty(box, 'offsetHeight', { value: 90, configurable: true });
      window.dispatchEvent(new Event('resize'));
      expect(watching()).toEqual(['0px 0px -90px 0px']);
    });

    it('re-arms the cards’ tap guard when «Новый ответ» goes by itself and the band shrinks', async () => {
      const { root, scrollUp, replyArrives, fixture } = await opened();
      scrollUp();
      await replyArrives();
      const thread = fixture.debugElement.query(By.directive(ChatThread)).componentInstance as {
        scrollEpoch: () => number;
      };
      const epoch = thread.scrollEpoch();
      FakeIntersectionObserver.instances
        .find((observer) => observer.observed.includes(rowOf(root, REPLY) as Element))
        ?.reach();
      expect(thread.scrollEpoch()).toBe(epoch + 1);
    });

    it('says each change of the turn once, politely, and never the seconds; opening says nothing', async () => {
      const { root, store, settle, announced } = await opened({ wake: 'queued', pending: 1 });
      const region = root.querySelector('[data-testid="chat-announce"]');
      expect(region?.getAttribute('role')).toBe('status');
      expect(root.querySelector('.thread__log')?.getAttribute('aria-live')).toBe('off');
      expect(announced()).toBe('');

      store.wake.set(
        chatStatusFixture({
          wake: 'running',
          pending: 1,
          job: { id: CHAT_FIXTURE_IDS.job, state: 'running' },
        }),
      );
      await settle();
      expect(announced()).toBe('PM начал работать над ответом.');
      expect(root.querySelector('[data-testid="chat-elapsed"]')).not.toBeNull();
      // The same phase read again says nothing new.
      const said = region?.innerHTML;
      store.wake.set(
        chatStatusFixture({
          wake: 'running',
          pending: 1,
          job: { id: CHAT_FIXTURE_IDS.job, state: 'running' },
        }),
      );
      await settle();
      expect(region?.innerHTML).toBe(said);
      expect(announced()).not.toMatch(/\d/);

      store.wake.set(chatStatusFixture({ wake: 'failed', pending: 1 }));
      await settle();
      expect(announced()).toBe('PM не ответил. Причина и кнопка «Повторить» — под последним сообщением.');
      // Only one message at a time in the region.
      expect(region?.children).toHaveLength(1);
    });
  });

  it('shows the thread oldest to newest, the wake line and the composer', async () => {
    const { root, settle } = await render();
    expect(root.querySelector('[data-testid="chat-loading"]')).not.toBeNull();
    http
      .expectOne((r) => r.url === CHAT)
      .flush({ messages: [pmMessageFixture(), ownerMessageFixture()], nextCursor: null });
    http.expectOne(STATUS).flush(chatStatusFixture({ wake: 'running', pending: 1 }));
    await settle();

    expect(rows(root)).toEqual([CHAT_FIXTURE_IDS.first, CHAT_FIXTURE_IDS.second]);
    expect(root.querySelector('[data-testid="chat-typing"]')?.textContent).toContain(
      'PM читает проект и пишет ответ',
    );
    expect(root.querySelector('[data-testid="chat-field"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="chat-empty"]')).toBeNull();
    expect(root.querySelector('[data-testid="chat-older"]')).toBeNull();
    expect(root.querySelector('[data-testid="chat-suggestions"]')).toBeNull();
  });

  it('says once, under the wake line, that updating the team’s plugin brings the chat’s actions back (#1553)', async () => {
    const { root, settle } = await render();
    http
      .expectOne((r) => r.url === CHAT)
      .flush({ messages: [pmMessageFixture(), ownerMessageFixture()], nextCursor: null });
    http.expectOne(STATUS).flush(chatStatusFixture({ pluginUpdate: true }));
    await settle();
    expect(root.querySelectorAll('[data-testid="chat-plugin-update"]')).toHaveLength(1);
    expect(root.querySelector('[data-testid="chat-plugin-update"]')?.textContent).toContain(
      'Обновите плагин команды',
    );
  });

  it('never tells a member to update the plugin: they cannot act on it', async () => {
    const { root, settle, host } = await render();
    host.canWrite.set(false);
    http
      .expectOne((r) => r.url === CHAT)
      .flush({ messages: [pmMessageFixture(), ownerMessageFixture()], nextCursor: null });
    http.expectOne(STATUS).flush(chatStatusFixture({ pluginUpdate: true }));
    await settle();
    expect(root.querySelector('[data-testid="chat-plugin-update"]')).toBeNull();
  });

  it('tells its host once when the store learns the team state changed, never on opening', async () => {
    const { fixture, settle, host } = await render();
    http.expectOne((r) => r.url === CHAT).flush({ messages: [pmMessageFixture()], nextCursor: null });
    http.expectOne(STATUS).flush(chatStatusFixture());
    await settle();
    expect(host.teamChanges).toBe(0);
    const store = fixture.debugElement.query(By.directive(ChatThread)).injector.get(ChatStore);
    store.teamChanged.update((n) => n + 1);
    await settle();
    expect(host.teamChanges).toBe(1);
    await settle();
    expect(host.teamChanges).toBe(1);
  });

  it('offers «продолжай» on the paused line only on the console tracker, else names the Actions panel', async () => {
    const { root, settle, host } = await render();
    host.takesCommandWords.set(false);
    http.expectOne((r) => r.url === CHAT).flush({ messages: [ownerMessageFixture()], nextCursor: null });
    http.expectOne(STATUS).flush(chatStatusFixture({ wake: 'queued', pending: 1, pausedBy: 'owner' }));
    await settle();
    const line = () => root.querySelector('[data-testid="chat-team-paused"]')?.textContent ?? '';
    expect(line()).toContain('«Действия» → «Возобновить»');
    expect(line()).not.toContain('продолжай');
    host.takesCommandWords.set(true);
    await settle();
    expect(line()).toContain('напишите «продолжай»');
  });

  it('resumes a team that stopped itself from its line, then reads the state again (#1612)', async () => {
    const { root, settle, host } = await render();
    const resume = vi.spyOn(TestBed.inject(TeamCommands), 'resume').mockResolvedValue(null);
    http.expectOne((r) => r.url === CHAT).flush({ messages: [ownerMessageFixture()], nextCursor: null });
    http
      .expectOne(STATUS)
      .flush(chatStatusFixture({ wake: 'queued', pending: 1, pausedBy: 'system:failure-streak' }));
    await settle();
    const press = async (): Promise<void> => {
      root.querySelector<HTMLButtonElement>('[data-testid="chat-resume"]')?.click();
      await settle();
    };
    await press();
    expect(resume).toHaveBeenCalledWith({ slug: SLUG, name: 'Team Console' });
    // The owner backed out: nothing to refresh.
    expect(host.teamChanges).toBe(0);
    http.expectNone(STATUS);

    resume.mockResolvedValue({ tone: 'positive', verb: 'x', detail: null, runLogUrl: null, at: '' });
    await press();
    expect(host.teamChanges).toBe(1);
    http.expectOne(STATUS).flush(chatStatusFixture({ wake: 'queued', pending: 1 }));
    await settle();
    expect(root.querySelector('[data-testid="chat-resume"]')).toBeNull();
  });

  it('says nothing of the plugin while the status does not ask for it', async () => {
    const { root, settle } = await render();
    http.expectOne((r) => r.url === CHAT).flush({ messages: [pmMessageFixture()], nextCursor: null });
    http.expectOne(STATUS).flush(chatStatusFixture({ pluginUpdate: false }));
    await settle();
    expect(root.querySelector('[data-testid="chat-plugin-update"]')).toBeNull();
  });

  it('carries a PM reply’s card under it; the owner taps it, a member reads it without buttons (#1553)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-30T10:45:00.000Z'));
    try {
      const card = chatActionFixture();
      const { root, settle, host, fixture } = await render();
      http
        .expectOne((r) => r.url === CHAT)
        .flush({ messages: [pmMessageFixture({ action: card }), ownerMessageFixture()], nextCursor: null });
      http.expectOne(STATUS).flush(chatStatusFixture({ actionsChangedAt: card.changedAt }));
      await settle();
      const reply = root.querySelector(`[data-message-id="${CHAT_FIXTURE_IDS.second}"]`) as HTMLElement;
      expect(reply.querySelector('tc-chat-message tc-chat-action-card')).not.toBeNull();
      expect(root.querySelector('[data-testid="chat-confirm-chip"]')?.textContent).toContain(
        'создать задачу',
      );

      // The card ignores a tap until it has held still (the tap guard).
      await vi.waitFor(() =>
        expect(root.querySelector('tc-chat-action-card')?.getAttribute('data-armed')).toBe('true'),
      );
      (root.querySelector('[data-testid="chat-action-yes"]') as HTMLButtonElement).click();
      const tap = http.expectOne(chatActionUrl(SLUG, card.id, 'confirm'));
      tap.flush(
        chatActionFixture({
          state: 'executed',
          link: { itemKey: 'TC-14' },
          changedAt: '2026-11-30T10:45:00.000Z',
        }),
      );
      await settle();
      expect(root.querySelector('[data-testid="chat-action-state"]')?.textContent?.trim()).toBe('Сделано');
      expect(root.querySelector('[data-testid="chat-confirm-chip"]')).toBeNull();

      host.canWrite.set(false);
      fixture.detectChanges();
      expect(root.querySelector('tc-chat-action-card')).not.toBeNull();
      expect(root.querySelector('[data-testid="chat-action-no"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks the card the chip names; after a replacing card, only that card’s own control brings the chip back (#1590)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-30T10:45:00.000Z'));
    try {
      const card = chatActionFixture();
      const replacing = chatActionFixture({
        id: CHAT_FIXTURE_IDS.otherAction,
        messageId: CHAT_FIXTURE_IDS.fourth,
      });
      const { root, settle, fixture } = await render();
      http
        .expectOne((r) => r.url === CHAT)
        .flush({ messages: [pmMessageFixture({ action: card }), ownerMessageFixture()], nextCursor: null });
      http.expectOne(STATUS).flush(chatStatusFixture({ actionsChangedAt: card.changedAt }));
      await settle();
      const marks = () => [...root.querySelectorAll('[data-testid="chat-action-chip-mark"]')];
      expect(marks()).toHaveLength(1);

      const store = fixture.debugElement.query(By.directive(ChatThread)).injector.get(ChatStore);
      store.messages.set([
        pmMessageFixture({ action: { ...card, state: 'stale', changedAt: '2026-11-30T10:44:00.000Z' } }),
        ownerMessageFixture(),
        pmMessageFixture({ id: CHAT_FIXTURE_IDS.fourth, action: replacing }),
      ]);
      await settle();
      expect(root.querySelector('[data-testid="chat-confirm-chip"]')).toBeNull();
      expect(marks()).toHaveLength(0);
      const controls = root.querySelectorAll<HTMLButtonElement>('[data-testid="chat-action-use-field"]');
      expect(controls).toHaveLength(1);
      expect(controls[0]?.closest('[data-message-id]')?.getAttribute('data-message-id')).toBe(
        CHAT_FIXTURE_IDS.fourth,
      );
      controls[0]?.click();
      await settle();
      expect(root.querySelector('[data-testid="chat-confirm-chip"]')).not.toBeNull();
      expect(marks()[0]?.closest('[data-message-id]')?.getAttribute('data-message-id')).toBe(
        CHAT_FIXTURE_IDS.fourth,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('says the thread is empty, and hides the composer for a member', async () => {
    const { root, settle, host, fixture } = await render();
    http.expectOne((r) => r.url === CHAT).flush({ messages: [], nextCursor: null });
    http.expectOne(STATUS).flush(chatStatusFixture({ latestMessageId: null }));
    await settle();
    const empty = root.querySelector('[data-testid="chat-empty"]') as HTMLElement;
    expect(empty.textContent).toContain('Здесь пока пусто');
    expect(empty.textContent).toContain('Напишите PM, что нужно');
    expect(root.querySelector('tc-send-message')).not.toBeNull();
    // A neutral glyph, not the done tick (#1145 F-E7); the empty-state rule's top-left block (#1423 O5).
    expect(empty.classList).toContain('tc-state-block--custom-icon');
    expect(empty.classList).toContain('tc-state-block--start');

    host.canWrite.set(false);
    fixture.detectChanges();
    expect(root.querySelector('tc-send-message')).toBeNull();
    // A member is not asked to write what they cannot send.
    expect(empty.textContent).toContain('Переписка команды с PM появится здесь');
  });

  it('hides the composer once the Worker refuses a send with 403', async () => {
    const { root, settle } = await render();
    http.expectOne((r) => r.url === CHAT).flush({ messages: [], nextCursor: null });
    http.expectOne(STATUS).flush(chatStatusFixture({ latestMessageId: null }));
    await settle();
    const field = root.querySelector('[data-testid="chat-field"]') as HTMLTextAreaElement;
    field.value = 'Hello';
    field.dispatchEvent(new Event('input'));
    (root.querySelector('[data-testid="chat-send"]') as HTMLButtonElement).click();
    http
      .expectOne(CHAT)
      .flush(
        { type: `${PROBLEM_TYPE_PREFIX}member-role`, title: 'x', status: 403 },
        { status: 403, statusText: 'Forbidden' },
      );
    await settle();
    expect(root.querySelector('tc-send-message')).toBeNull();
  });

  it('loads the older page when the top comes into view, in front of the thread, and keeps reading while it fits', async () => {
    const { root, settle } = await render();
    http
      .expectOne((r) => r.url === CHAT)
      .flush({
        messages: [pmMessageFixture({ id: CHAT_FIXTURE_IDS.fourth })],
        nextCursor: CHAT_FIXTURE_IDS.fourth,
      });
    http.expectOne(STATUS).flush(chatStatusFixture({ latestMessageId: CHAT_FIXTURE_IDS.fourth }));
    await settle();
    expect(root.querySelector('[data-testid="chat-older"]')).not.toBeNull();
    const [observer] = FakeIntersectionObserver.instances;
    expect(observer?.observed).toHaveLength(1);

    observer?.reach();
    const older = http.expectOne((r) => r.params.get('before') === CHAT_FIXTURE_IDS.fourth);
    older.flush({
      messages: [ownerMessageFixture({ id: CHAT_FIXTURE_IDS.third })],
      nextCursor: CHAT_FIXTURE_IDS.third,
    });
    await settle();
    expect(rows(root)).toEqual([CHAT_FIXTURE_IDS.third, CHAT_FIXTURE_IDS.fourth]);

    // The top is still on screen (jsdom has no layout): the next page is read without another scroll.
    const next = http.expectOne((r) => r.params.get('before') === CHAT_FIXTURE_IDS.third);
    next.flush({ messages: [pmMessageFixture(), ownerMessageFixture()], nextCursor: null });
    await settle();
    expect(rows(root)).toEqual([
      CHAT_FIXTURE_IDS.first,
      CHAT_FIXTURE_IDS.second,
      CHAT_FIXTURE_IDS.third,
      CHAT_FIXTURE_IDS.fourth,
    ]);
    expect(root.querySelector('[data-testid="chat-older"]')).toBeNull();
  });

  it('offers suggested first messages over the composer of an empty thread, in a named group of buttons', async () => {
    const { root, settle, host, fixture } = await render();
    http.expectOne((r) => r.url === CHAT).flush({ messages: [], nextCursor: null });
    http.expectOne(STATUS).flush(chatStatusFixture({ latestMessageId: null }));
    await settle();
    const group = root.querySelector('[data-testid="chat-suggestions"]') as HTMLElement;
    expect(group.getAttribute('role')).toBe('group');
    expect(group.getAttribute('aria-label')).toBe('Примеры первого сообщения');
    const chips = [...group.querySelectorAll<HTMLButtonElement>('button[tc-action-chip]')];
    expect(chips.map((chip) => chip.textContent?.trim())).toEqual([
      'Что сейчас в работе?',
      'Что мешает команде?',
      'Что будет в следующем спринте?',
      'Что покажете на демо?',
    ]);
    expect(chips.every((chip) => chip.type === 'button')).toBe(true);
    // Chips come first in the composer block, so Tab reaches them before the field they fill.
    expect(group.nextElementSibling?.tagName.toLowerCase()).toBe('tc-send-message');

    host.canWrite.set(false);
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="chat-suggestions"]')).toBeNull();
  });

  it('a draft already in the field when the thread mounts starts the chips off (#1536)', async () => {
    TestBed.inject(PersistedStateStore).setChatDraft(SLUG, 'Уже написанное до открытия чата');
    const { root, settle } = await render();
    http.expectOne((r) => r.url === CHAT).flush({ messages: [], nextCursor: null });
    http.expectOne(STATUS).flush(chatStatusFixture({ latestMessageId: null }));
    await settle();
    const chips = [...root.querySelectorAll<HTMLButtonElement>('[data-testid="chat-suggestion"]')];
    expect(chips).toHaveLength(4);
    expect(chips.every((chip) => !chip.disabled)).toBe(true);
    expect(chips.every((chip) => chip.getAttribute('aria-disabled') === 'true')).toBe(true);
    const field = root.querySelector('[data-testid="chat-field"]') as HTMLTextAreaElement;
    expect(field.value).toBe('Уже написанное до открытия чата');
  });

  it('a tapped suggestion fills the composer and sends nothing by default', async () => {
    const { root, settle } = await render();
    http.expectOne((r) => r.url === CHAT).flush({ messages: [], nextCursor: null });
    http.expectOne(STATUS).flush(chatStatusFixture({ latestMessageId: null }));
    await settle();
    root.querySelector<HTMLButtonElement>('[data-testid="chat-suggestion"]')?.click();
    await settle();
    const field = root.querySelector('[data-testid="chat-field"]') as HTMLTextAreaElement;
    expect(field.value).toBe('Что сейчас в работе?');
    http.expectNone(CHAT);
  });

  it("a second tapped suggestion replaces the first chip's text, leaving every chip on (#1544)", async () => {
    const { root, settle } = await render();
    http.expectOne((r) => r.url === CHAT).flush({ messages: [], nextCursor: null });
    http.expectOne(STATUS).flush(chatStatusFixture({ latestMessageId: null }));
    await settle();
    const chip = (): HTMLButtonElement[] => [
      ...root.querySelectorAll<HTMLButtonElement>('[data-testid="chat-suggestion"]'),
    ];
    const field = root.querySelector('[data-testid="chat-field"]') as HTMLTextAreaElement;

    chip()[0]?.click();
    await settle();
    expect(field.value).toBe('Что сейчас в работе?');
    expect(chip().every((c) => !c.hasAttribute('aria-disabled'))).toBe(true);

    chip()[1]?.click();
    await settle();
    expect(field.value).toBe('Что мешает команде?');
    expect(chip().every((c) => !c.hasAttribute('aria-disabled'))).toBe(true);
    http.expectNone(CHAT);
  });

  it('editing a filled suggestion turns the chips off (#1544)', async () => {
    const { root, settle } = await render();
    http.expectOne((r) => r.url === CHAT).flush({ messages: [], nextCursor: null });
    http.expectOne(STATUS).flush(chatStatusFixture({ latestMessageId: null }));
    await settle();
    const chip = (): HTMLButtonElement[] => [
      ...root.querySelectorAll<HTMLButtonElement>('[data-testid="chat-suggestion"]'),
    ];
    const field = root.querySelector('[data-testid="chat-field"]') as HTMLTextAreaElement;

    chip()[0]?.click();
    await settle();
    expect(chip().every((c) => !c.hasAttribute('aria-disabled'))).toBe(true);

    field.value = 'Что сейчас в работе? Срочно';
    field.dispatchEvent(new Event('input'));
    await settle();
    expect(chip().every((c) => c.getAttribute('aria-disabled') === 'true')).toBe(true);

    field.value = '';
    field.dispatchEvent(new Event('input'));
    await settle();
    expect(chip().every((c) => !c.hasAttribute('aria-disabled'))).toBe(true);
  });

  it.each<ChatSuggestionAction>(['fill', 'send'])(
    "with %s, the chips are off while the owner's own draft is in the field, and on again once it is cleared",
    async (action) => {
      const { root, settle, host } = await render();
      host.suggestionAction.set(action);
      http.expectOne((r) => r.url === CHAT).flush({ messages: [], nextCursor: null });
      http.expectOne(STATUS).flush(chatStatusFixture({ latestMessageId: null }));
      await settle();
      const field = root.querySelector('[data-testid="chat-field"]') as HTMLTextAreaElement;
      const chips = (): HTMLButtonElement[] => [
        ...root.querySelectorAll<HTMLButtonElement>('[data-testid="chat-suggestion"]'),
      ];
      const typeText = async (value: string): Promise<void> => {
        field.value = value;
        field.dispatchEvent(new Event('input'));
        await settle();
      };

      await typeText('Мой черновик');
      expect(chips()).toHaveLength(4);
      // Off, never native `disabled` (#1536): still focusable, the reason read through `aria-describedby`.
      expect(chips().every((chip) => !chip.disabled)).toBe(true);
      expect(chips().every((chip) => chip.getAttribute('aria-disabled') === 'true')).toBe(true);
      expect(chips().every((chip) => chip.getAttribute('aria-describedby') === 'chat-suggestions-off')).toBe(
        true,
      );
      const reason = root.querySelector('[data-testid="chat-suggestions-off"]');
      expect(reason?.id).toBe('chat-suggestions-off');
      expect(reason?.textContent).toContain('Очистите поле');
      chips()[0]?.click();
      await settle();
      expect(field.value).toBe('Мой черновик');
      http.expectNone(CHAT);

      await typeText('   ');
      expect(chips().every((chip) => chip.hasAttribute('aria-disabled'))).toBe(false);
      expect(root.querySelector('[data-testid="chat-suggestions-off"]')).toBeNull();
    },
  );

  it("with the switch on send, a tapped suggestion is sent as the owner's message", async () => {
    const { root, settle, host } = await render();
    host.suggestionAction.set('send');
    http.expectOne((r) => r.url === CHAT).flush({ messages: [], nextCursor: null });
    http.expectOne(STATUS).flush(chatStatusFixture({ latestMessageId: null }));
    await settle();
    root.querySelector<HTMLButtonElement>('[data-testid="chat-suggestion"]')?.click();
    await settle();
    const request = http.expectOne(CHAT);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toMatchObject({ body: 'Что сейчас в работе?' });
    request.flush(
      {
        message: ownerMessageFixture({ body: 'Что сейчас в работе?' }),
        status: chatStatusFixture({ wake: 'queued', pending: 1 }),
      },
      { status: 201, statusText: 'Created' },
    );
    await settle();
    expect(rows(root)).toEqual([CHAT_FIXTURE_IDS.first]);
    expect(root.querySelector('[data-testid="chat-suggestions"]')).toBeNull();
  });

  it('shows a sent message at once as sending, then as the stored row; a drop leaves it with Retry', async () => {
    const { root, settle } = await render();
    http.expectOne((r) => r.url === CHAT).flush({ messages: [], nextCursor: null });
    http.expectOne(STATUS).flush(chatStatusFixture({ latestMessageId: null }));
    await settle();
    const field = root.querySelector('[data-testid="chat-field"]') as HTMLTextAreaElement;
    field.value = 'What is new?';
    field.dispatchEvent(new Event('input'));
    (root.querySelector('[data-testid="chat-send"]') as HTMLButtonElement).click();
    await settle();
    const pending = root.querySelector('[data-testid="chat-pending"]') as HTMLElement;
    expect(pending.querySelector('tc-chat-message')?.getAttribute('data-state')).toBe('sending');

    const request = http.expectOne(CHAT);
    const key = (request.request.body as { clientKey: string }).clientKey;
    request.error(new ProgressEvent('error'), { status: 0 });
    await settle();
    expect(
      root.querySelector('[data-testid="chat-pending"] tc-chat-message')?.getAttribute('data-state'),
    ).toBe('failed');

    (root.querySelector('[data-testid="chat-retry"]') as HTMLButtonElement).click();
    const retried = http.expectOne(CHAT);
    expect(retried.request.body).toEqual({ body: 'What is new?', clientKey: key });
    retried.flush(
      {
        message: ownerMessageFixture({ body: 'What is new?' }),
        status: chatStatusFixture({ wake: 'queued', pending: 1 }),
      },
      { status: 201, statusText: 'Created' },
    );
    await settle();
    expect(root.querySelector('[data-testid="chat-pending"]')).toBeNull();
    expect(rows(root)).toEqual([CHAT_FIXTURE_IDS.first]);
    expect(root.querySelector('tc-chat-wake')?.getAttribute('data-wake')).toBe('queued');
  });

  it('shows the error block with Retry when the thread cannot be read', async () => {
    const { root, settle } = await render();
    http.expectOne((r) => r.url === CHAT).error(new ProgressEvent('error'), { status: 0 });
    http.expectOne(STATUS).error(new ProgressEvent('error'), { status: 0 });
    await settle();
    expect(root.querySelector('[data-testid="chat-error"]')?.textContent).toContain('Нет сети');
    (root.querySelector('[data-testid="chat-error-retry"]') as HTMLButtonElement).click();
    http.expectOne(STATUS).flush(chatStatusFixture({ latestMessageId: CHAT_FIXTURE_IDS.first }));
    await settle();
    http.expectOne((r) => r.url === CHAT).flush({ messages: [ownerMessageFixture()], nextCursor: null });
    await settle();
    expect(rows(root)).toEqual([CHAT_FIXTURE_IDS.first]);
  });

  describe('«Нужен ваш ответ»: a card waiting below (#1618)', () => {
    const OTHER_REPLY = '01M6YSNJ00000000000000C005';
    const NEWER_REPLY = '01M6YSNJ00000000000000C006';
    /** The composer's top edge in the window, for every case: what is under it is hidden. */
    const FREE_BOTTOM = 600;
    let scrollTo: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-30T10:45:00.000Z'));
      scrollTo = vi.fn();
      Object.defineProperty(document.documentElement, 'scrollTo', { value: scrollTo, configurable: true });
    });

    afterEach(() => {
      vi.useRealTimers();
      Reflect.deleteProperty(document.documentElement, 'scrollTo');
    });

    async function opened(cards = [chatActionFixture()], isOwner = true) {
      const view = await render();
      view.host.canWrite.set(isOwner);
      const messages = [
        ownerMessageFixture(),
        ...cards.map((card) => pmMessageFixture({ id: card.messageId, action: card })),
      ];
      http.expectOne((r) => r.url === CHAT).flush({ messages, nextCursor: null });
      http.expectOne(STATUS).flush(
        chatStatusFixture({
          latestMessageId: messages.at(-1)?.id ?? null,
          ...(cards[0] === undefined ? {} : { actionsChangedAt: cards[0].changedAt }),
        }),
      );
      await view.settle();
      const thread = view.fixture.debugElement.query(By.directive(ChatThread));
      const store = thread.injector.get(ChatStore);
      const epoch = (): number => (thread.componentInstance as { scrollEpoch: () => number }).scrollEpoch();
      const cardOf = (id: string): HTMLElement =>
        view.root.querySelector<HTMLElement>(`[data-action-id="${id}"]`) as HTMLElement;
      const buttonsOf = (id: string): HTMLElement[] => [
        ...cardOf(id).querySelectorAll<HTMLElement>(
          '[data-testid="chat-action-yes"], [data-testid="chat-action-no"]',
        ),
      ];
      /** The live watch on the waiting cards' buttons. */
      const watch = (): FakeIntersectionObserver | undefined =>
        FakeIntersectionObserver.instances.find(
          (observer) =>
            !observer.disconnected &&
            observer.observed.some((element) => element.matches('[data-testid="chat-action-no"]')),
        );
      /** The browser reports every button of card `id` ending at `bottom` in the window. */
      const place = async (id: string, bottom: number): Promise<void> => {
        for (const button of buttonsOf(id)) {
          watch()?.place(button, bottom, FREE_BOTTOM);
        }
        await view.settle();
      };
      const cue = (): HTMLButtonElement | null =>
        view.root.querySelector<HTMLButtonElement>('[data-testid="chat-answer-cue"]');
      scrollTo.mockClear();
      return { ...view, store, epoch, cardOf, buttonsOf, watch, place, cue };
    }

    it('shows above the composer while a waiting card’s buttons are under it or below the view', async () => {
      const { place, cue, root, watch } = await opened();
      expect(watch()?.options).toMatchObject({ rootMargin: '1000000px 0px -0px 0px', threshold: [0, 1] });
      expect(cue()).toBeNull();
      // Half of «Нет» under the composer is not in view.
      await place(CHAT_FIXTURE_IDS.action, FREE_BOTTOM + 20);
      expect(cue()?.textContent?.trim()).toBe('Нужен ваш ответ');
      expect(cue()?.querySelector('tc-icon')?.getAttribute('name')).toBe('chevron-down');
      expect(root.querySelector('.thread__composer')?.contains(cue())).toBe(true);
      expect(root.querySelector('[data-testid="chat-new-reply"]')).toBeNull();
      expect(scrollTo).not.toHaveBeenCalled();
    });

    it('gives no cue for a card above the view or with its buttons in view', async () => {
      const { place, cue } = await opened();
      await place(CHAT_FIXTURE_IDS.action, -300);
      expect(cue()).toBeNull();
      await place(CHAT_FIXTURE_IDS.action, FREE_BOTTOM - 10);
      expect(cue()).toBeNull();
    });

    it('goes once the buttons come into view, re-arming the cards as the band shrinks, and comes back above it', async () => {
      const { place, cue, epoch } = await opened();
      await place(CHAT_FIXTURE_IDS.action, 1400);
      expect(cue()).not.toBeNull();
      const before = epoch();
      await place(CHAT_FIXTURE_IDS.action, FREE_BOTTOM - 10);
      expect(cue()).toBeNull();
      expect(epoch()).toBeGreaterThan(before);
      // The reader scrolls up again past the card.
      await place(CHAT_FIXTURE_IDS.action, 900);
      expect(cue()).not.toBeNull();
    });

    it.each(['executed', 'dismissed', 'expired', 'stale'] as const)(
      'goes when the card is %s: nothing is left to answer',
      async (state) => {
        const { place, cue, store, settle, watch, epoch } = await opened();
        await place(CHAT_FIXTURE_IDS.action, 1400);
        expect(cue()).not.toBeNull();
        const before = epoch();
        store.messages.update((held) =>
          held.map((message) =>
            message.action === undefined
              ? message
              : { ...message, action: { ...message.action, state, changedAt: '2026-11-30T10:44:00.000Z' } },
          ),
        );
        await settle();
        expect(cue()).toBeNull();
        expect(watch()).toBeUndefined();
        // The band shrank without the button: what lay under the finger may have moved, so cards wait again.
        expect(epoch()).toBeGreaterThan(before);
      },
    );

    it('goes when the card’s time runs out on screen, with no read', async () => {
      // The store's one expiry timer is due in 100 ms of real time; the clock has moved on by the time it fires.
      vi.setSystemTime(new Date('2026-11-30T10:45:59.900Z'));
      const { place, cue, fixture } = await opened([
        chatActionFixture({ expiresAt: '2026-11-30T10:46:00.000Z' }),
      ]);
      await place(CHAT_FIXTURE_IDS.action, 1400);
      expect(cue()).not.toBeNull();
      vi.setSystemTime(new Date('2026-11-30T10:47:00.000Z'));
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(cue()).toBeNull();
      });
    });

    it('goes while the owner’s yes to a decision waits to be sent, and may come back after the undo', async () => {
      const decision = chatDecisionFixture({ expiresAt: '2026-11-30T12:00:00.000Z' });
      const { place, cue, store, settle, watch } = await opened([decision]);
      await place(decision.id, 1400);
      expect(cue()).not.toBeNull();
      store.answer(decision, 'confirm');
      await settle();
      expect(cue()).toBeNull();
      expect(watch()).toBeUndefined();
      store.undoHeld(decision.id);
      await settle();
      await place(decision.id, 1400);
      expect(cue()).not.toBeNull();
    });

    it('goes while an answer is on its way, and comes back when it is refused and the card stays open', async () => {
      const { place, cue, store, settle } = await opened();
      await place(CHAT_FIXTURE_IDS.action, 1400);
      const answered = store.tap(CHAT_FIXTURE_IDS.action, 'dismiss');
      await settle();
      expect(cue()).toBeNull();
      http
        .expectOne((request) => request.method === 'POST')
        .flush(null, { status: 503, statusText: 'Service Unavailable' });
      await answered;
      await settle();
      await place(CHAT_FIXTURE_IDS.action, 1400);
      expect(cue()).not.toBeNull();
    });

    it('never shows to a member, who cannot answer a card', async () => {
      const member = await opened([chatActionFixture()], false);
      expect(member.watch()).toBeUndefined();
      expect(member.cue()).toBeNull();
    });

    it('leaves when the owner loses the composer while it shows', async () => {
      const { place, cue, host, settle, watch } = await opened();
      await place(CHAT_FIXTURE_IDS.action, 1400);
      expect(cue()).not.toBeNull();
      host.canWrite.set(false);
      await settle();
      expect(cue()).toBeNull();
      expect(watch()).toBeUndefined();
    });

    it('lets «Новый ответ» win, then shows itself in the same button once that is gone', async () => {
      const { place, cue, root, store, settle } = await opened();
      await place(CHAT_FIXTURE_IDS.action, 1400);
      const button = cue();
      expect(button).not.toBeNull();
      vi.spyOn(root.querySelector('.thread__end') as HTMLElement, 'getBoundingClientRect').mockReturnValue(
        DOMRect.fromRect({ x: 0, y: window.innerHeight + 2000, width: 1, height: 1 }),
      );
      store.messages.update((held) => [
        ...held,
        pmMessageFixture({ id: NEWER_REPLY, body: 'One more thing.' }),
      ]);
      await settle();
      expect(cue()).toBeNull();
      const reply = root.querySelector<HTMLButtonElement>('[data-testid="chat-new-reply"]');
      expect(reply?.textContent?.trim()).toBe('Новый ответ');
      expect(root.querySelectorAll('.thread__fresh button')).toHaveLength(1);
      // One element throughout: nothing in the band is removed and drawn again.
      expect(reply).toBe(button);

      FakeIntersectionObserver.instances
        .find((observer) =>
          observer.observed.includes(root.querySelector(`[data-message-id="${NEWER_REPLY}"]`) as Element),
        )
        ?.reach();
      await settle();
      expect(root.querySelector('[data-testid="chat-new-reply"]')).toBeNull();
      expect(cue()).toBe(button);
    });

    it('leads to the first waiting card below the view when several wait', async () => {
      const first = chatActionFixture();
      const second = chatActionFixture({ id: CHAT_FIXTURE_IDS.otherAction, messageId: OTHER_REPLY });
      const { place, cue, root, settle } = await opened([first, second]);
      await place(first.id, -200);
      await place(second.id, 1400);
      cue()?.click();
      await settle();
      expect(root.querySelector(`[data-action-id="${second.id}"] [data-testid="chat-action"]`)).toBe(
        document.activeElement,
      );
    });

    it('takes the reader to the card, its buttons above the composer, at once; re-arms it and focuses the card, not «Да»', async () => {
      const { place, cue, root, settle, epoch, buttonsOf, cardOf } = await opened();
      document.body.append(root);
      onTestFinished(() => root.remove());
      await place(CHAT_FIXTURE_IDS.action, 1400);
      const box = root.querySelector<HTMLElement>('.thread__composer') as HTMLElement;
      Object.defineProperty(box, 'offsetHeight', { value: 180, configurable: true });
      Object.defineProperty(document.documentElement, 'clientHeight', { value: 780, configurable: true });
      onTestFinished(() => {
        Reflect.deleteProperty(document.documentElement, 'clientHeight');
      });
      const [yes, no] = buttonsOf(CHAT_FIXTURE_IDS.action);
      vi.spyOn(cardOf(CHAT_FIXTURE_IDS.action), 'getBoundingClientRect').mockReturnValue(
        DOMRect.fromRect({ x: 0, y: 1600, width: 340, height: 420 }),
      );
      vi.spyOn(yes as HTMLElement, 'getBoundingClientRect').mockReturnValue(
        DOMRect.fromRect({ x: 0, y: 1900, width: 300, height: 44 }),
      );
      vi.spyOn(no as HTMLElement, 'getBoundingClientRect').mockReturnValue(
        DOMRect.fromRect({ x: 0, y: 1956, width: 300, height: 44 }),
      );
      const scrollTop = vi.spyOn(document.documentElement, 'scrollTop', 'get').mockReturnValue(1000);
      await vi.waitFor(() => expect(cardOf(CHAT_FIXTURE_IDS.action).getAttribute('data-armed')).toBe('true'));
      const before = epoch();
      cue()?.click();
      await settle();
      // The lowest button ends at 2000 on screen + 1000 scrolled; 780 − 180 of the window is free.
      expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 3000 - 600 });
      expect(epoch()).toBeGreaterThan(before);
      expect(cardOf(CHAT_FIXTURE_IDS.action).getAttribute('data-armed')).toBe('false');
      expect(document.activeElement).toBe(
        cardOf(CHAT_FIXTURE_IDS.action).querySelector('[data-testid="chat-action"]'),
      );
      expect(document.activeElement).not.toBe(yes);
      expect(cue()).toBeNull();
      scrollTop.mockRestore();
    });

    it('stays when the card is taller than the view: the jump shows its start, unread text is never skipped', async () => {
      const { place, cue, root, settle, buttonsOf, cardOf } = await opened();
      await place(CHAT_FIXTURE_IDS.action, 1400);
      const box = root.querySelector<HTMLElement>('.thread__composer') as HTMLElement;
      Object.defineProperty(box, 'offsetHeight', { value: 180, configurable: true });
      Object.defineProperty(document.documentElement, 'clientHeight', { value: 780, configurable: true });
      onTestFinished(() => {
        Reflect.deleteProperty(document.documentElement, 'clientHeight');
      });
      vi.spyOn(cardOf(CHAT_FIXTURE_IDS.action), 'getBoundingClientRect').mockReturnValue(
        DOMRect.fromRect({ x: 0, y: 700, width: 340, height: 1500 }),
      );
      for (const button of buttonsOf(CHAT_FIXTURE_IDS.action)) {
        vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(
          DOMRect.fromRect({ x: 0, y: 2100, width: 300, height: 44 }),
        );
      }
      cue()?.click();
      await settle();
      expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 700 });
      expect(cue()).not.toBeNull();
    });

    // Chromium fires blur while it removes a focused element, WebKit and Firefox fire none.
    it.each([
      ['a browser that fires no blur on removal', false],
      ['a browser that fires blur on removal', true],
    ])(
      'keeps focus when the button goes while it has it, on the card it led to: %s',
      async (_name, firesBlur) => {
        const { place, cue, root, cardOf } = await opened();
        document.body.append(root);
        onTestFinished(() => root.remove());
        await place(CHAT_FIXTURE_IDS.action, 1400);
        const button = cue() as HTMLButtonElement;
        button.focus();
        expect(document.activeElement).toBe(button);
        if (firesBlur) {
          const remove = button.remove.bind(button);
          const parent = button.closest('.thread__fresh') as HTMLElement;
          const removeParent = parent.remove.bind(parent);
          button.remove = () => (button.dispatchEvent(new FocusEvent('blur')), remove());
          parent.remove = () => (button.dispatchEvent(new FocusEvent('blur')), removeParent());
        }
        await place(CHAT_FIXTURE_IDS.action, FREE_BOTTOM - 10);
        expect(cue()).toBeNull();
        expect(document.activeElement).toBe(
          cardOf(CHAT_FIXTURE_IDS.action).querySelector('[data-testid="chat-action"]'),
        );
      },
    );

    it('does not blink as its own arrival grows the band, and moves no reader who is not at the end', async () => {
      const { place, cue, root, watch } = await opened();
      vi.spyOn(root.querySelector('.thread__end') as HTMLElement, 'getBoundingClientRect').mockReturnValue(
        DOMRect.fromRect({ x: 0, y: window.innerHeight + 2000, width: 1, height: 1 }),
      );
      const box = root.querySelector<HTMLElement>('.thread__composer') as HTMLElement;
      const growth = FakeResizeObserver.instances.find((candidate) => candidate.observed.includes(box));
      growth?.resize(120);
      await place(CHAT_FIXTURE_IDS.action, 1400);
      const first = watch();
      expect(cue()).not.toBeNull();
      // The button made the band taller: the watch is set up again with the new margin, and has not reported yet.
      Object.defineProperty(box, 'offsetHeight', { value: 164, configurable: true });
      growth?.resize(164);
      TestBed.inject(ApplicationRef).tick();
      expect(first?.disconnected).toBe(true);
      expect(watch()?.options?.rootMargin).toBe('1000000px 0px -164px 0px');
      expect(cue()).not.toBeNull();
      expect(scrollTo).not.toHaveBeenCalled();
    });

    it('disconnects its watch on a switch to another project and when the thread goes', async () => {
      const { place, cue, host, settle, watch, fixture } = await opened();
      await place(CHAT_FIXTURE_IDS.action, 1400);
      const first = watch();
      host.slug.set('other-project');
      fixture.detectChanges();
      expect(first?.disconnected).toBe(true);
      http
        .expectOne((r) => r.url === projectChatUrl('other-project'))
        .flush({ messages: [pmMessageFixture({ action: chatActionFixture() })], nextCursor: null });
      http.expectOne(chatStatusUrl('other-project')).flush(chatStatusFixture());
      await settle();
      // The old project's cue is not carried over: the new watch has said nothing yet.
      expect(cue()).toBeNull();
      const second = watch();
      expect(second).toBeDefined();
      expect(second).not.toBe(first);
      fixture.destroy();
      expect(second?.disconnected).toBe(true);
    });
  });

  describe('files under a message (#1555)', () => {
    const PHOTO = { ...attachmentFixture({ mediaType: 'image/png' }), frames: [] };

    async function opened(isOwner = true) {
      const view = await render();
      view.host.canWrite.set(isOwner);
      http
        .expectOne((r) => r.url === CHAT)
        .flush({
          messages: [ownerMessageFixture({ body: '[files]', attachments: [PHOTO] })],
          nextCursor: null,
        });
      http.expectOne(STATUS).flush(chatStatusFixture());
      await view.settle();
      return view;
    }

    it('shows them without the stored marker, and opens the viewer over the message’s own files', async () => {
      const viewer = vi.spyOn(TestBed.inject(AttachmentViewer), 'open').mockResolvedValue();
      const { root } = await opened();
      expect(root.textContent).not.toContain('[files]');
      root.querySelector<HTMLButtonElement>('[data-testid="attachment-tile"]')?.click();
      expect(viewer).toHaveBeenCalledOnce();
      const options = viewer.mock.calls[0]?.[0];
      expect(options).toMatchObject({ slug: SLUG, files: [PHOTO], start: PHOTO.id, canRemove: true });
    });

    it('turns a file the owner deleted into its line at once', async () => {
      const viewer = vi.spyOn(TestBed.inject(AttachmentViewer), 'open').mockResolvedValue();
      const { root, settle } = await opened();
      root.querySelector<HTMLButtonElement>('[data-testid="attachment-tile"]')?.click();
      viewer.mock.calls[0]?.[0].onRemoved(PHOTO.id);
      await settle();
      expect(root.querySelector('[data-testid="attachment-tile"]')).toBeNull();
      expect(root.querySelector('[data-testid="attachment-gone"]')?.textContent).toContain('Файл удалён');
    });

    describe('a command word sent with a file', () => {
      async function withBody(body: string, change: (host: Host) => void = () => undefined, files = [PHOTO]) {
        const view = await render();
        change(view.host);
        http
          .expectOne((r) => r.url === CHAT)
          .flush({ messages: [ownerMessageFixture({ body, attachments: files })], nextCursor: null });
        http.expectOne(STATUS).flush(chatStatusFixture());
        await view.settle();
        return view.root.querySelector('[data-testid="chat-command-with-files"]');
      }

      // Read from the stored message alone, so a reload shows it as well.
      it('is said to have run nothing', async () => {
        expect((await withBody('пауза'))?.textContent).toContain('в нём есть файл');
      });

      it('gets no line without the file', async () => {
        expect(await withBody('пауза', undefined, [])).toBeNull();
      });

      it('gets no line as a part of a sentence', async () => {
        expect(await withBody('поставь на паузу до завтра')).toBeNull();
      });

      it('gets no line for a member, who can send nothing', async () => {
        expect(await withBody('пауза', (host) => host.canWrite.set(false))).toBeNull();
      });

      it('gets no line on a project whose chat takes no command words', async () => {
        expect(await withBody('пауза', (host) => host.takesCommandWords.set(false))).toBeNull();
      });
    });

    it('offers a member no deletion', async () => {
      const viewer = vi.spyOn(TestBed.inject(AttachmentViewer), 'open').mockResolvedValue();
      const { root } = await opened(false);
      root.querySelector<HTMLButtonElement>('[data-testid="attachment-tile"]')?.click();
      expect(viewer.mock.calls[0]?.[0].canRemove).toBe(false);
    });
  });
});
