import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus, TemplateRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { decisionsUrl } from '@console/entities/item';
import { AnsweredItems, NeedsYouCounts } from '@console/entities/project';
import type { QuestionItem } from '@console/entities/question';
import { provideConsoleI18n } from '@console/shared/i18n';
import { Sheet } from '@console/shared/ui';
import { ANSWER_REPLAY_WINDOW_MS, type OwnerQuestionDto } from '@shared/contracts';
import { Subject } from 'rxjs';
import { AnswerQuestion } from './answer-question';
import { answerLookupUrl, answerUrl } from './answer.client';
import { DecisionConfirmSheet, type DecisionConfirmData } from './decision-confirm-sheet';
import { ReasonSheet } from './reason-sheet';

const REVISION = '4fdbcf007ba5a92712945378e5051f6db059e9303a5135d02d997c944e936e36';
const QUESTIONS: readonly OwnerQuestionDto[] = [
  {
    number: 1,
    text: 'Which storage do we use?',
    options: [
      { letter: 'a', text: 'Cloudflare R2, free up to 10 GB', recommended: true },
      { letter: 'b', text: 'Self-hosted SeaweedFS', recommended: false },
    ],
  },
  {
    number: 2,
    text: 'Who can answer from the phone?',
    options: [
      { letter: 'a', text: 'The owner only', recommended: true },
      { letter: 'b', text: 'The owner and an approver', recommended: false },
    ],
  },
];

const ITEM: QuestionItem = {
  project: { slug: 'team-console', name: 'team-console' },
  section: 'question',
  number: 412,
  key: null,
  askId: null,
  title: 'Artifact storage',
  url: 'https://github.com/geeera/team-console/issues/412',
  ask: null,
  body: null,
  authorTrusted: true,
  allowedCommands: ['approve', 'reject'],
  category: 'scope',
  categories: ['scope'],
  recommendation: null,
  context: {
    summary: 'Хранилище для артефактов',
    question: null,
    why: null,
    ifApproved: 'Превью хранятся 90 дней.',
    ifRejected: null,
    costAndRisk: '$5 в месяц',
    structured: true,
  },
  ownerQuestions: QUESTIONS,
  ownerQuestionsRevision: REVISION,
};

const URL = answerUrl('team-console', 412);
const LOOKUP_URL = answerLookupUrl('team-console', 412);
const WRITTEN = {
  commentId: 7,
  url: 'https://github.com/geeera/team-console/issues/412#issuecomment-7',
  section: 'question',
  command: 'approve',
  replayed: false,
};

function problem(slug: string, status: number, extensions: Record<string, unknown> = {}) {
  return [
    { type: `https://team-console/problems/${slug}`, title: 'x', status, ...extensions },
    { status, statusText: 'Refused' },
  ] as const;
}

interface SheetCall {
  readonly content: unknown;
  readonly options: { readonly title: string; readonly data?: unknown };
  readonly closed: Subject<unknown>;
}

async function setup(item: QuestionItem = ITEM) {
  const calls: SheetCall[] = [];
  const sheet = {
    confirm: vi.fn(async () => true),
    open: vi.fn((content: unknown, options: SheetCall['options']) => {
      const closed = new Subject<unknown>();
      calls.push({ content, options, closed });
      return { closed };
    }),
  };
  const record = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideConsoleI18n(),
      { provide: Sheet, useValue: sheet },
      { provide: AnsweredItems, useValue: { record } },
      { provide: NeedsYouCounts, useValue: { refresh: vi.fn(async () => undefined) } },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(AnswerQuestion);
  fixture.componentRef.setInput('item', item);
  fixture.detectChanges();
  await fixture.whenStable();
  const root = fixture.nativeElement as HTMLElement;
  const http = TestBed.inject(HttpTestingController);
  const render = async (): Promise<void> => {
    fixture.detectChanges();
    await fixture.whenStable();
  };
  const radio = (question: number, letter: string): HTMLInputElement => {
    const input = root.querySelector<HTMLInputElement>(
      `fieldset[data-question="${question}"] input[data-letter="${letter}"]`,
    );
    if (input === null) {
      throw new Error(`no radio ${question}${letter}`);
    }
    return input;
  };
  const choose = async (question: number, letter: string): Promise<void> => {
    const input = radio(question, letter);
    input.checked = true;
    input.dispatchEvent(new Event('change'));
    await render();
  };
  const primary = (): HTMLButtonElement | null => root.querySelector('[data-command="approve"]');
  return { fixture, root, http, sheet, calls, record, render, radio, choose, primary };
}

describe('AnswerQuestion on an option card (#1323)', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('preselects the recommended option of every question, one fieldset per question, and offers «Как рекомендовано»', async () => {
    const { root, radio, primary } = await setup();

    const fieldsets = root.querySelectorAll('fieldset');
    expect(fieldsets).toHaveLength(2);
    expect(fieldsets[0]?.querySelector('legend')?.textContent?.trim()).toBe(
      'Вопрос 1. Which storage do we use?',
    );
    expect(root.querySelector('ol')).toBeNull();
    expect(radio(1, 'a').checked).toBe(true);
    expect(radio(2, 'a').checked).toBe(true);
    // Radios share a name per item and question, so arrows move within a question and Tab between them.
    expect(radio(1, 'a').name).toBe(radio(1, 'b').name);
    expect(radio(1, 'a').name).not.toBe(radio(2, 'a').name);
    expect(radio(1, 'a').closest('label')?.textContent).toContain('Рекомендуем');
    expect(primary()?.textContent?.trim()).toBe('Как рекомендовано');
    expect(root.querySelector('[data-testid="option-summary"]')).toBeNull();
  });

  it('says what changed, sums it up and turns the button into «Ответить так»; «Вернуть (a)» undoes it', async () => {
    const { root, choose, radio, primary, render } = await setup();

    await choose(2, 'b');

    expect(root.querySelector('[data-testid="option-changed"]')?.textContent).toContain(
      'Изменено. Команда рекомендовала (a).',
    );
    expect(root.querySelector('fieldset[data-question="2"]')?.getAttribute('aria-describedby')).toBe(
      root.querySelector('[data-testid="option-changed"]')?.id,
    );
    expect(root.querySelector('[data-testid="option-summary"]')?.textContent).toContain(
      'Вопрос 2: (b) вместо (a)',
    );
    expect(primary()?.textContent?.trim()).toBe('Ответить так');
    // The recommendation and the choice stay two marks: the chip stays on (a).
    expect(radio(2, 'a').closest('label')?.textContent).toContain('Рекомендуем');

    root.querySelector<HTMLButtonElement>('[data-testid="option-restore"]')?.click();
    await render();

    expect(radio(2, 'a').checked).toBe(true);
    expect(root.querySelector('[data-testid="option-changed"]')).toBeNull();
    expect(primary()?.textContent?.trim()).toBe('Как рекомендовано');
  });

  it('leaves the answer row to its host with `actionsOutside`, which renders `actions` (slice 3b: the queue pins it)', async () => {
    const { fixture, root, render } = await setup();
    expect(root.querySelector('[data-command="approve"]')).not.toBeNull();

    fixture.componentRef.setInput('actionsOutside', true);
    await render();
    expect(root.querySelector('[data-command]')).toBeNull();
    expect(root.querySelector('tc-option-answer')).not.toBeNull();
    expect(fixture.componentInstance.actions()).toBeInstanceOf(TemplateRef);
  });

  it('hasUnsent says whether a changed choice or a comment would be lost (slice 3: the queue asks first)', async () => {
    const { fixture, choose, root, render } = await setup();
    expect(fixture.componentInstance.hasUnsent()).toBe(false);

    await choose(2, 'b');
    expect(fixture.componentInstance.hasUnsent()).toBe(true);

    root.querySelector<HTMLButtonElement>('[data-testid="option-restore"]')?.click();
    await render();
    expect(fixture.componentInstance.hasUnsent()).toBe(false);

    const comment = root.querySelector('textarea') as HTMLTextAreaElement;
    comment.value = 'Keep it cheap';
    comment.dispatchEvent(new Event('input'));
    await render();
    expect(fixture.componentInstance.hasUnsent()).toBe(true);
  });

  it('writes a scope item at once, bound to the revision with every choice; the comment is what the owner said', async () => {
    const { fixture, http, choose, root, record, render } = await setup();
    const answered = vi.fn();
    fixture.componentInstance.answered.subscribe(answered);
    await choose(2, 'b');
    const comment = root.querySelector<HTMLTextAreaElement>('[data-testid="option-comment"]');
    if (comment === null) {
      throw new Error('no comment field');
    }
    comment.value = '  Давайте сначала без approver  ';
    comment.dispatchEvent(new Event('input'));
    await render();

    const done = fixture.componentInstance.answer('approve');
    // A second tap while the first is in flight sends nothing.
    await fixture.componentInstance.answer('approve');
    const sent = http.expectOne(URL);
    expect(sent.request.body).toEqual({
      command: 'approve',
      ownerSaid: 'Давайте сначала без approver',
      via: 'web',
      decision: {
        revision: REVISION,
        choices: [
          { number: 1, letter: 'a' },
          { number: 2, letter: 'b' },
        ],
        confirmed: false,
      },
    });
    sent.flush(WRITTEN, { status: 201, statusText: 'Created' });
    await done;

    expect(answered).toHaveBeenCalledWith(expect.objectContaining({ changes: [{ number: 2, letter: 'b' }] }));
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ decided: { changes: [{ number: 2, letter: 'b' }] } }),
    );
  });

  it('writes a money item only from the confirmation sheet, with confirmed: true; cancel writes nothing', async () => {
    const money: QuestionItem = { ...ITEM, category: 'money', categories: ['money', 'legal'] };
    const { fixture, http, calls, choose, radio } = await setup(money);
    await choose(1, 'b');

    const cancelled = fixture.componentInstance.answer('approve');
    await Promise.resolve();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.content).toBe(DecisionConfirmSheet);
    expect(calls[0]?.options.title).toBe('Подтвердите решение о деньгах');
    const data = calls[0]?.options.data as DecisionConfirmData;
    expect(data.categories).toEqual(['money', 'legal']);
    expect(data.costAndRisk).toBe('$5 в месяц');
    http.expectNone(URL);
    calls[0]?.closed.next(false);
    await cancelled;
    // The choice survives the cancel.
    expect(radio(1, 'b').checked).toBe(true);

    const confirmed = fixture.componentInstance.answer('approve');
    await Promise.resolve();
    const sheet = calls[1];
    const sending = (sheet?.options.data as DecisionConfirmData).send();
    const sent = http.expectOne(URL);
    expect(sent.request.body).toMatchObject({
      command: 'approve',
      ownerSaid: 'Ответить так',
      decision: {
        revision: REVISION,
        confirmed: true,
        choices: [
          { number: 1, letter: 'b' },
          { number: 2, letter: 'a' },
        ],
      },
    });
    sent.flush(WRITTEN, { status: 201, statusText: 'Created' });
    await sending;
    sheet?.closed.next(true);
    await confirmed;
  });

  it('shows «Вопрос изменился» on a stale revision, resets the choice, keeps the comment and reads the list again', async () => {
    const { fixture, http, choose, root, render } = await setup();
    const refresh = vi.fn();
    fixture.componentInstance.refreshRequested.subscribe(refresh);
    await choose(2, 'b');
    const comment = root.querySelector<HTMLTextAreaElement>('[data-testid="option-comment"]');
    if (comment === null) {
      throw new Error('no comment field');
    }
    comment.value = 'Keep me';
    comment.dispatchEvent(new Event('input'));
    await render();

    const done = fixture.componentInstance.answer('approve');
    http.expectOne(URL).flush(...problem('question-changed', 409, { revision: 'b'.repeat(64) }));
    await done;
    await render();

    const banner = root.querySelector('[data-testid="decision-banner"]');
    expect(banner?.getAttribute('role')).toBe('alert');
    expect(banner?.textContent).toContain('Вопрос изменился');
    expect(root.querySelector('[data-testid="answer-error"]')).toBeNull();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(root.querySelector('[data-testid="option-changed"]')).toBeNull();
    expect(root.querySelector<HTMLTextAreaElement>('[data-testid="option-comment"]')?.value).toBe('Keep me');
    expect(root.ownerDocument.activeElement?.closest('[data-testid="decision-banner"]')).not.toBeNull();
  });

  it('never swaps new questions in silently under a choice the owner made', async () => {
    const { fixture, choose, root, render, radio } = await setup();
    await choose(1, 'b');

    fixture.componentRef.setInput('item', {
      ...ITEM,
      ownerQuestions: [{ ...QUESTIONS[0], text: 'Which storage, again?' }, QUESTIONS[1]],
      ownerQuestionsRevision: 'c'.repeat(64),
    });
    await render();

    expect(root.querySelector('[data-testid="decision-banner"]')?.getAttribute('data-banner')).toBe(
      'changed',
    );
    expect(radio(1, 'a').checked).toBe(true);
  });

  it('says «На этот вопрос уже ответили» when another answer took this revision, and offers no answer', async () => {
    const { fixture, http, root, render } = await setup();

    const done = fixture.componentInstance.answer('approve');
    http.expectOne(URL).flush(
      ...problem('already-answered', 409, {
        url: 'https://github.com/geeera/team-console/issues/412#issuecomment-3',
        decidedAt: '2026-12-10T11:20:00.000Z',
      }),
    );
    await done;
    await render();

    const banner = root.querySelector('[data-testid="decision-banner"]');
    expect(banner?.getAttribute('data-banner')).toBe('already');
    expect(banner?.querySelector('a')?.getAttribute('href')).toBe(
      'https://github.com/geeera/team-console/issues/412#issuecomment-3',
    );
    expect(root.querySelector('fieldset')).toBeNull();
    expect(root.querySelector('[data-command]')).toBeNull();
  });

  describe('a retry that finds the revision answered (#1323 rework)', () => {
    let clock = 0;
    beforeEach(() => {
      clock = Date.parse('2026-12-10T09:15:00Z');
      vi.spyOn(Date, 'now').mockImplementation(() => clock);
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    const OTHER = {
      url: 'https://github.com/geeera/team-console/issues/412#issuecomment-3',
      decidedAt: '2026-12-10T09:16:00.000Z',
    };

    /** Chooses Q2: (b), taps «Ответить так» and loses the response: the card shows offline with Retry. */
    async function lostChange() {
      const rendered = await setup();
      const answered = vi.fn();
      rendered.fixture.componentInstance.answered.subscribe(answered);
      await rendered.choose(2, 'b');
      const done = rendered.fixture.componentInstance.answer('approve');
      rendered.http.expectOne(URL).error(new ProgressEvent('error'), { status: 0 });
      await done;
      await rendered.render();
      return { ...rendered, answered };
    }

    function expectBanner(
      root: HTMLElement,
      answered: ReturnType<typeof vi.fn>,
      record: ReturnType<typeof vi.fn>,
    ) {
      const banner = root.querySelector('[data-testid="decision-banner"]');
      expect(banner?.getAttribute('data-banner')).toBe('already');
      expect(banner?.querySelector('a')?.getAttribute('href')).toBe(OTHER.url);
      expect(answered).not.toHaveBeenCalled();
      expect(record).not.toHaveBeenCalled();
      expect(root.textContent).not.toContain('Решено');
    }

    it('a repeat answered by another decision shows «уже ответили», never «Решено» with this choice', async () => {
      const { fixture, http, root, answered, record, render } = await lostChange();

      const retried = fixture.componentInstance.retry();
      http.expectOne(URL).flush(...problem('already-answered', 409, OTHER));
      await retried;
      await render();

      expectBanner(root, answered, record);
    });

    it('past the window, a lookup that finds another answer to the revision shows the banner too', async () => {
      const { fixture, http, root, answered, record, render } = await lostChange();

      clock += ANSWER_REPLAY_WINDOW_MS + 1_000;
      const retried = fixture.componentInstance.retry();
      http.expectNone(URL);
      http.expectOne(LOOKUP_URL).flush(...problem('already-answered', 409, OTHER));
      await retried;
      await render();

      expectBanner(root, answered, record);
    });

    it('past the window, a lookup the server matched to this very answer is «Решено» with the change', async () => {
      const { fixture, http, answered, record } = await lostChange();

      clock += ANSWER_REPLAY_WINDOW_MS + 1_000;
      const retried = fixture.componentInstance.retry();
      http.expectOne(LOOKUP_URL).flush({ answer: { ...WRITTEN, replayed: true } });
      await retried;

      http.expectNone(URL);
      expect(answered).toHaveBeenCalledWith(
        expect.objectContaining({ changes: [{ number: 2, letter: 'b' }] }),
      );
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({ decided: { changes: [{ number: 2, letter: 'b' }] } }),
      );
    });

    it('on the tracker, a repeat refused as already answered is the banner as well', async () => {
      const tracker: QuestionItem = { ...ITEM, key: 'TC-412', url: null };
      const { fixture, http, root, render, record } = await setup(tracker);
      const answered = vi.fn();
      fixture.componentInstance.answered.subscribe(answered);
      const done = fixture.componentInstance.answer('approve');
      await Promise.resolve();
      const first = http.expectOne(decisionsUrl('team-console', 412));
      const key = first.request.headers.get('Idempotency-Key');
      first.error(new ProgressEvent('error'), { status: 0 });
      await done;

      const retried = fixture.componentInstance.retry();
      const again = http.expectOne(decisionsUrl('team-console', 412));
      expect(again.request.headers.get('Idempotency-Key')).toBe(key);
      again.flush(...problem('already-answered', 409, { decisionId: 8, decidedAt: OTHER.decidedAt }));
      await retried;
      await render();

      expect(root.querySelector('[data-testid="decision-banner"]')?.getAttribute('data-banner')).toBe(
        'already',
      );
      expect(answered).not.toHaveBeenCalled();
      expect(record).not.toHaveBeenCalled();
    });
  });

  it('keeps the choice on a dropped answer, and «Повторить» sends the very same request', async () => {
    const { fixture, http, choose, root, render } = await setup();
    await choose(2, 'b');

    const done = fixture.componentInstance.answer('approve');
    const first = http.expectOne(URL);
    const body = first.request.body as unknown;
    first.error(new ProgressEvent('error'), { status: 0 });
    await done;
    await render();
    expect(root.querySelector('[data-testid="answer-error"]')?.getAttribute('data-kind')).toBe('offline');
    expect(root.querySelector('[data-testid="option-changed"]')).not.toBeNull();

    const retried = fixture.componentInstance.retry();
    const second = http.expectOne(URL);
    expect(second.request.body).toEqual(body);
    second.flush(WRITTEN, { status: 201, statusText: 'Created' });
    await retried;
  });

  it('binds a reject to the revision too, with no choices', async () => {
    const { fixture, http, calls } = await setup();

    const done = fixture.componentInstance.answer('reject');
    await Promise.resolve();
    expect(calls[0]?.content).toBe(ReasonSheet);
    calls[0]?.closed.next('Не сейчас');
    await Promise.resolve();
    await Promise.resolve();
    const sent = http.expectOne(URL);
    expect(sent.request.body).toEqual({
      command: 'reject',
      text: 'Не сейчас',
      ownerSaid: 'Отклонить',
      via: 'web',
      decision: { revision: REVISION, confirmed: false },
    });
    sent.flush({ ...WRITTEN, command: 'reject' }, { status: 201, statusText: 'Created' });
    await done;
  });

  it("puts the owner's words into a tracker decision's text, with the binding", async () => {
    const tracker: QuestionItem = { ...ITEM, key: 'TC-412', url: null };
    const { fixture, http } = await setup(tracker);

    const done = fixture.componentInstance.answer('approve');
    await Promise.resolve();
    const sent = http.expectOne(decisionsUrl('team-console', 412));
    expect(sent.request.body).toEqual({
      command: 'approve',
      text: 'Как рекомендовано',
      askId: null,
      reversesCommentId: null,
      via: 'web',
      decision: {
        revision: REVISION,
        choices: [
          { number: 1, letter: 'a' },
          { number: 2, letter: 'a' },
        ],
        confirmed: false,
      },
    });
    sent.flush(
      {
        id: 3,
        command: 'approve',
        text: 'Как рекомендовано',
        askId: null,
        reversesCommentId: null,
        via: 'web',
        decidedAt: 'x',
        sourceUrl: null,
      },
      { status: 201, statusText: 'Created' },
    );
    await done;
  });

  it('is a plain card without a revision: the server could not check the answer against what was shown', async () => {
    const { root } = await setup({ ...ITEM, ownerQuestionsRevision: null });

    expect(root.querySelector('fieldset')).toBeNull();
    expect(root.querySelector('[data-command="approve"]')?.textContent?.trim()).toBe('Утвердить');
  });
});

// #1323 slice 4: the push button «Как рекомендовано» opens the confirmation; only «Подтвердить» writes, `via: 'push'`.
describe('AnswerQuestion from the push button (#1323 slice 4)', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('opens «Ответить как рекомендовано?» for a scope item and writes nothing until «Подтвердить»', async () => {
    const { fixture, http, calls } = await setup();
    const card = fixture.componentInstance;
    expect(card.canConfirmRecommended()).toBe(true);

    const opened = card.confirmRecommended();
    await Promise.resolve();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.content).toBe(DecisionConfirmSheet);
    expect(calls[0]?.options.title).toBe('Ответить как рекомендовано?');
    const data = calls[0]?.options.data as DecisionConfirmData;
    expect(data.categories).toEqual([]);
    expect(data.overrides).toEqual({});
    http.expectNone(URL);
    expect(card.canConfirmRecommended(), 'one sheet at a time').toBe(false);

    const sending = data.send();
    const sent = http.expectOne(URL);
    expect(sent.request.body).toEqual({
      command: 'approve',
      ownerSaid: 'Как рекомендовано',
      via: 'push',
      decision: {
        revision: REVISION,
        confirmed: true,
        choices: [
          { number: 1, letter: 'a' },
          { number: 2, letter: 'a' },
        ],
      },
    });
    sent.flush(WRITTEN, { status: 201, statusText: 'Created' });
    await sending;
    calls[0]?.closed.next(true);
    await opened;
  });

  it('«Вернуться к вопросу» writes nothing and leaves the card answerable', async () => {
    const { fixture, http, calls } = await setup();
    const opened = fixture.componentInstance.confirmRecommended();
    await Promise.resolve();
    calls[0]?.closed.next(false);
    await opened;

    http.expectNone(URL);
    expect(fixture.componentInstance.canConfirmRecommended()).toBe(true);
  });

  it('a money item gets its category’s sheet, recommended choices even after a changed radio', async () => {
    const money: QuestionItem = { ...ITEM, category: 'money', categories: ['money'] };
    const { fixture, calls, choose, radio, render } = await setup(money);
    await choose(2, 'b');

    const opened = fixture.componentInstance.confirmRecommended();
    await Promise.resolve();
    expect(calls[0]?.options.title).toBe('Подтвердите решение о деньгах');
    expect((calls[0]?.options.data as DecisionConfirmData).overrides).toEqual({});
    calls[0]?.closed.next(false);
    await opened;
    await render();
    expect(radio(2, 'a').checked).toBe(true);
  });

  it('refuses where no option card takes «Как рекомендовано»', async () => {
    const plain = await setup({ ...ITEM, ownerQuestionsRevision: null });
    expect(plain.fixture.componentInstance.canConfirmRecommended()).toBe(false);
    await plain.fixture.componentInstance.confirmRecommended();
    expect(plain.calls).toHaveLength(0);
  });

  it('shows «Вопрос изменился» on request and then takes no push confirmation', async () => {
    const { fixture, root, render, calls } = await setup();
    fixture.componentInstance.showQuestionChanged();
    await render();

    const banner = root.querySelector('[data-testid="decision-banner"]');
    expect(banner?.getAttribute('data-banner')).toBe('changed');
    expect(banner?.getAttribute('role')).toBe('alert');
    expect(banner?.textContent).toContain('Вопрос изменился');
    expect(fixture.componentInstance.canConfirmRecommended()).toBe(false);
    await fixture.componentInstance.confirmRecommended();
    expect(calls).toHaveLength(0);
  });
});
