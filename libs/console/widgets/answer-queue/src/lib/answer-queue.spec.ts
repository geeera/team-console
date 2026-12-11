import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ANSWERED_ITEMS_STORAGE, AnsweredItems, NeedsYouCounts } from '@console/entities/project';
import { type QuestionItem, STAMP_HOLD_MS } from '@console/entities/question';
import { AnswerClient, type AnswerResult } from '@console/features/answer-question';
import { provideConsoleI18n, TranslocoService } from '@console/shared/i18n';
import { Sheet } from '@console/shared/ui';
import { AnswerQueueOpener } from './answer-queue-opener';
import { type AnswerQueueSource, queueKeyOf } from './answer-queue.model';

function item(slug: string, number: number): QuestionItem {
  return {
    project: { slug, name: slug },
    section: 'question',
    number,
    key: null,
    askId: null,
    title: `Item ${String(number)} of ${slug}`,
    url: `https://github.com/geeera/${slug}/issues/${String(number)}`,
    ask: null,
    body: null,
    authorTrusted: true,
    allowedCommands: ['approve', 'reject'],
    category: null,
    categories: [],
    recommendation: null,
    context: null,
  };
}

const ITEMS = [item('a', 1), item('a', 2), item('b', 7)];

class FakeSource implements AnswerQueueSource {
  readonly queueItems = signal<readonly QuestionItem[]>(ITEMS);
  readonly loads = signal(1);
  readonly readSlugs = signal<ReadonlySet<string>>(new Set(['a', 'b']));
  readonly reload = vi.fn(() => Promise.resolve());
  readonly focusLead = vi.fn();

  /** A fresh read of the list with these items. */
  read(items: readonly QuestionItem[]): void {
    this.queueItems.set(items);
    this.loads.update((count) => count + 1);
  }
}

class FakeClient {
  result: AnswerResult = {
    ok: true,
    response: {
      commentId: 1,
      url: 'https://github.com/x',
      section: 'question',
      command: 'approve',
      replayed: false,
    },
  };
  readonly submit = vi.fn((): Promise<AnswerResult> => Promise.resolve(this.result));
}

function overlay(): HTMLElement {
  return document.querySelector('.cdk-overlay-container') as HTMLElement;
}

async function settle(): Promise<void> {
  for (let index = 0; index < 6; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe('AnswerQueue', () => {
  let source: FakeSource;
  let client: FakeClient;
  let t: (key: string, params?: Record<string, unknown>) => string;

  beforeEach(async () => {
    source = new FakeSource();
    client = new FakeClient();
    await TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideConsoleI18n(),
        { provide: AnswerClient, useValue: client },
        { provide: NeedsYouCounts, useValue: { refresh: () => Promise.resolve() } },
        { provide: ANSWERED_ITEMS_STORAGE, useValue: { read: () => null, write: () => undefined } },
      ],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const transloco = TestBed.inject(TranslocoService);
    t = (key, params) => transloco.translate(key, params);
  });

  afterEach(async () => {
    TestBed.inject(Sheet).closeAll();
    await settle();
    overlay()?.remove();
  });

  /** Opens the queue; `closed` settles once it has closed (wrapped, so awaiting the opening does not wait for it). */
  async function open(items: readonly QuestionItem[] = ITEMS): Promise<{ closed: Promise<void> }> {
    const closed = TestBed.inject(AnswerQueueOpener).open(source, items);
    await settle();
    return { closed };
  }

  const subtitle = (): string => overlay().querySelector('.tc-sheet__subtitle')?.textContent?.trim() ?? '';
  const shownNumber = (): string | null =>
    overlay().querySelector('[data-testid="queue-card"]')?.getAttribute('data-number') ?? null;
  const announcement = (): string =>
    overlay().querySelector('[data-testid="queue-announcement"]')?.textContent ?? '';
  const click = (selector: string): void => {
    (overlay().querySelector(selector) as HTMLElement).click();
  };
  const stampHeld = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, STAMP_HOLD_MS + 50));

  it('opens over a snapshot of the list in its order, «1 из 3», titled «По очереди», focus on the card title', async () => {
    await open();
    const dialog = overlay().querySelector('tc-sheet-container') as HTMLElement;
    expect(dialog.querySelector('.tc-sheet__title')?.textContent?.trim()).toBe(t('queue.title'));
    expect(subtitle()).toBe(t('queue.position', { pos: 1, total: 3 }));
    expect(shownNumber()).toBe('1');
    const title = dialog.querySelector('[tc-card-title]') as HTMLElement;
    expect(document.activeElement).toBe(title);
    const described = document.getElementById(title.getAttribute('aria-describedby') ?? '');
    expect(described?.textContent).toBe(t('queue.position', { pos: 1, total: 3 }));
  });

  it('pins the answer row in the dialog footer beside «Пропустить»; the card keeps none of its own (slice 3b)', async () => {
    await open();
    const foot = overlay().querySelector('.tc-sheet__foot') as HTMLElement;
    const card = overlay().querySelector('[data-testid="queue-card"]') as HTMLElement;
    expect(card.querySelector('[data-command]')).toBeNull();
    const buttons = [...foot.querySelectorAll('button')].map(
      (button) => button.getAttribute('data-testid') ?? button.getAttribute('data-command'),
    );
    expect(buttons).toEqual(['queue-skip', 'approve', 'reject']);

    click('[data-testid="queue-skip"]');
    await settle();
    expect(shownNumber()).toBe('2');
    expect(foot.isConnected ? foot : overlay().querySelector('.tc-sheet__foot')).not.toBeNull();
    expect(overlay().querySelectorAll('.tc-sheet__foot [data-command="approve"]')).toHaveLength(1);
  });

  it('«Пропустить» writes nothing, leaves the item waiting and shows the next card at once', async () => {
    await open();
    click('[data-testid="queue-skip"]');
    await settle();
    expect(client.submit).not.toHaveBeenCalled();
    expect(TestBed.inject(AnsweredItems).has('a', 1)).toBe(false);
    expect(shownNumber()).toBe('2');
    expect(subtitle()).toBe(t('queue.position', { pos: 2, total: 3 }));
    expect(announcement()).toContain(t('queue.announceNext', { pos: 2, total: 3, title: 'Item 2 of a' }));
  });

  it('an answer stamps the card for the hold, reads the list again, then moves on with focus on the next title', async () => {
    await open();
    click('[data-command="approve"]');
    await settle();
    expect(client.submit).toHaveBeenCalledTimes(1);
    expect(overlay().querySelector('tc-card.tc-card--stamped')).not.toBeNull();
    expect(source.reload).toHaveBeenCalled();
    expect(shownNumber()).toBe('1');

    await stampHeld();
    await settle();
    expect(shownNumber()).toBe('2');
    expect(subtitle()).toBe(t('queue.position', { pos: 2, total: 3 }));
    expect(document.activeElement).toBe(overlay().querySelector('[tc-card-title]'));
    expect(announcement()).toContain(t('queue.announceNext', { pos: 2, total: 3, title: 'Item 2 of a' }));
  });

  it('passes over an item a fresh read no longer lists, says so and drops it from the total', async () => {
    await open();
    source.read([item('a', 1), item('b', 7)]);
    click('[data-testid="queue-skip"]');
    await settle();
    expect(shownNumber()).toBe('7');
    expect(subtitle()).toBe(t('queue.position', { pos: 2, total: 2 }));
    expect(announcement()).toContain(t('queue.goneSkipped', { n: 2 }));
  });

  it('keeps an item of a project the fresh read did not reach: unknown is not gone', async () => {
    await open();
    source.readSlugs.set(new Set(['b']));
    source.read([item('b', 7)]);
    click('[data-testid="queue-skip"]');
    await settle();
    expect(shownNumber()).toBe('2');
  });

  it('passes over an item answered from this device meanwhile', async () => {
    await open();
    TestBed.inject(AnsweredItems).record({
      slug: 'a',
      number: 2,
      command: 'approve',
      url: '',
      answeredAt: new Date().toISOString(),
    });
    click('[data-testid="queue-skip"]');
    await settle();
    expect(shownNumber()).toBe('7');
  });

  it('a failed answer keeps the card with the error; «Пропустить» still works', async () => {
    client.result = { ok: false, failure: { kind: 'offline', recovery: 'retry', retryAfter: null } };
    await open();
    click('[data-command="approve"]');
    await settle();
    expect(overlay().querySelector('[data-testid="answer-error"]')).not.toBeNull();
    expect(shownNumber()).toBe('1');
    expect(subtitle()).toBe(t('queue.position', { pos: 1, total: 3 }));

    click('[data-testid="queue-skip"]');
    await settle();
    expect(shownNumber()).toBe('2');
  });

  describe('the end', () => {
    it('is the clear desk once every item was answered, focused', async () => {
      await open([item('a', 1)]);
      click('[data-command="approve"]');
      await settle();
      await stampHeld();
      await settle();
      const end = overlay().querySelector('[data-testid="queue-end"]') as HTMLElement;
      expect(end.getAttribute('data-end')).toBe('clear');
      expect(end.textContent).toContain(t('needsYou.clear.stamp'));
      expect(document.activeElement).toBe(end);
      expect(subtitle()).toBe('');
      expect(overlay().querySelector('[data-testid="queue-skip"]')).toBeNull();
    });

    it('sums up the skipped and goes through just those again', async () => {
      await open([item('a', 1), item('a', 2)]);
      click('[data-testid="queue-skip"]');
      await settle();
      click('[data-testid="queue-skip"]');
      await settle();
      const end = overlay().querySelector('[data-testid="queue-end"]') as HTMLElement;
      expect(end.textContent).toContain(t('queue.endSkipped', { answered: 0, skipped: 2 }));

      click('[data-testid="queue-review-skipped"]');
      await settle();
      expect(shownNumber()).toBe('1');
      expect(subtitle()).toBe(t('queue.position', { pos: 1, total: 2 }));
    });

    it('offers what arrived while the owner answered', async () => {
      await open([item('a', 1)]);
      source.read([item('a', 1), item('b', 9)]);
      click('[data-testid="queue-skip"]');
      await settle();
      const arrived = overlay().querySelector('[data-testid="queue-arrived"]') as HTMLElement;
      expect(arrived.textContent).toContain(t('queue.newArrived', { n: 1 }));

      click('[data-testid="queue-answer-new"]');
      await settle();
      expect(shownNumber()).toBe('9');
      expect(subtitle()).toBe(t('queue.position', { pos: 1, total: 1 }));
    });
  });

  it('closes at once with nothing unsent, and resolves the opener', async () => {
    const { closed } = await open();
    let isClosed = false;
    void closed.then(() => (isClosed = true));
    (overlay().querySelector('.tc-sheet__close') as HTMLElement).click();
    await settle();
    expect(overlay().querySelector('tc-sheet-container')).toBeNull();
    expect(isClosed).toBe(true);
  });

  it('respects reduced motion through the shared classes: the card enters with `.m-push`, the meter steps', async () => {
    await open();
    expect(overlay().querySelector('[data-testid="queue-card"]')?.classList.contains('m-push')).toBe(true);
    expect(overlay().querySelector('tc-meter .tc-meter__fill--appear')).toBeNull();
  });

  it('keys the snapshot by project and number', () => {
    expect(queueKeyOf(item('a', 1))).not.toBe(queueKeyOf(item('b', 1)));
  });
});
