import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { queuedJobFixture } from '@console/entities/job';
import {
  ANSWERED_ITEMS_STORAGE,
  AnsweredItems,
  NEEDS_YOU_URL,
  NeedsYouCounts,
  OverviewApi,
  type Overview,
  type OverviewProject,
} from '@console/entities/project';
import { NEEDS_YOU_ITEMS_URL, projectQuestionsUrl, type QuestionItem } from '@console/entities/question';
import { answerUrl } from '@console/features/answer-question';
import { ProjectStops } from '@console/features/stop-account';
import { TeamStatusStore, teamStatusUrl } from '@console/entities/team-run';
import { localShortDayOf, provideConsoleI18n, TranslocoService } from '@console/shared/i18n';
import { ANSWERS } from '@shared/owner-grammar';
import { problemTypeOf } from '@shared/contracts';
import type {
  TeamStatusDto,
  NeedsYouDto,
  NeedsYouItemDto,
  NeedsYouProjectRef,
  QuestionsDto,
  Section,
} from '@shared/contracts';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { QuestionList, STAMP_HOLD_MS } from './question-list';

// The plugin's own inbox (`brief.needs`) for real repositories, written by libs/worker/read-models/fixtures/golden.py.
const GOLDEN_DIR = resolve(import.meta.dirname, '../../../../../worker/read-models/fixtures');

interface GoldenItem {
  readonly section: Section;
  readonly number: number;
  readonly title: string;
  readonly url: string | null;
  readonly ask: string | null;
}

function goldenInbox(name: string): GoldenItem[] {
  const expected = JSON.parse(readFileSync(resolve(GOLDEN_DIR, `${name}.expected.json`), 'utf8')) as {
    inbox: { items: GoldenItem[] };
  };
  return expected.inbox.items;
}

/** Needs you's summary (#1549: the page header's subtitle), as the list hands it over. */
function leadOf(fixture: ComponentFixture<unknown>): { readonly n: number; readonly k: number } | null {
  return (fixture.debugElement.query(By.directive(QuestionList)).componentInstance as QuestionList).lead();
}

function leadTextOf(fixture: ComponentFixture<unknown>): string {
  const lead = leadOf(fixture);
  return lead === null ? '' : TestBed.inject(TranslocoService).translate('needsYou.lead', lead);
}

const TC: NeedsYouProjectRef = { slug: 'team-console', name: 'Team Console' };
/** `questions.empty.hint`: the empty list's words while the team's state is not known. */
const NEUTRAL_HINT = 'Когда команде понадобится ваше решение';

/** #1423 C1: with nothing waiting, the attention rows sit inside «Всё отвечено». */
function expectCaughtUpWithRows(root: HTMLElement): void {
  const panel = root.querySelector('[data-testid="caught-up"]') as HTMLElement;
  expect(panel.textContent).toContain('Всё отвечено');
  expect(panel.textContent).toContain('Вопросов нет, но проектам ниже нужно ваше внимание.');
  expect(panel.querySelector('[data-testid="project-attention"]')).not.toBeNull();
}

function needsYouItem(
  project: NeedsYouProjectRef,
  number: number,
  overrides: Partial<NeedsYouItemDto> = {},
): NeedsYouItemDto {
  return {
    section: 'question',
    number,
    key: null,
    askId: null,
    title: `Item ${number}`,
    url: `https://github.com/geeera/${project.slug}/issues/${number}`,
    ask: null,
    authorTrusted: true,
    category: null,
    categories: [],
    recommendation: null,
    context: null,
    project,
    allowedCommands: ['approve', 'reject'],
    ...overrides,
  };
}

function needsYouBody(items: NeedsYouItemDto[], extra: Partial<NeedsYouDto> = {}): NeedsYouDto {
  const slugs = [...new Map(items.map((item) => [item.project.slug, item.project])).values()];
  return {
    items,
    projects: slugs.map((project) => ({
      ...project,
      setup: false,
      setupUrl: null,
      paused: false,
      pausedUrl: null,
      problem: null,
    })),
    omittedProjects: [],
    ...extra,
  };
}

@Component({
  imports: [QuestionList],
  template: `<tc-question-list [project]="project()" [showReceipts]="showReceipts()" />`,
})
class Host {
  readonly project = signal<NeedsYouProjectRef | null>(null);
  readonly showReceipts = signal(true);
}

describe('QuestionList', () => {
  let http: HttpTestingController;
  /** The caught-up panel's «Что делают команды» read (#1423 C1); pending unless a test answers it. */
  let overviewLoad: ReturnType<typeof vi.fn<() => Promise<Overview>>>;

  async function tick(): Promise<void> {
    for (let index = 0; index < 5; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  async function render(project: NeedsYouProjectRef | null) {
    overviewLoad = vi.fn<() => Promise<Overview>>(() => new Promise<Overview>(() => undefined));
    await TestBed.configureTestingModule({
      imports: [Host],
      providers: [
        { provide: OverviewApi, useValue: { load: () => overviewLoad() } },
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideConsoleI18n(),
        { provide: ANSWERED_ITEMS_STORAGE, useValue: { read: () => null, write: () => undefined } },
      ],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.project.set(project);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const settle = async (): Promise<void> => {
      await tick();
      await fixture.whenStable();
    };
    const numbers = () =>
      [...root.querySelectorAll('li[data-number]')].map((row) => Number(row.getAttribute('data-number')));
    return { fixture, root, settle, numbers };
  }

  afterEach(() => http.verify());

  it.each(['team-console', 'storify', 'edge-cases'])(
    'a project lists the same items, in the same order, as the plugin inbox of %s',
    async (name) => {
      const golden = goldenInbox(name);
      const { settle, numbers, root } = await render(TC);
      const body: QuestionsDto = {
        items: golden.map((item) => ({
          ...item,
          key: null,
          askId: null,
          authorTrusted: true,
          category: null,
          categories: [],
          recommendation: null,
          context: null,
          body: '',
          allowedCommands: ANSWERS[item.section],
        })),
      };
      http.expectOne(projectQuestionsUrl(TC.slug)).flush(body);
      await settle();

      expect(numbers()).toEqual(golden.map((item) => item.number));
      expect([...root.querySelectorAll('tc-question-card h2')].map((title) => title.textContent)).toEqual(
        golden.map((item) => item.title),
      );
      expect(root.querySelector('[data-testid="project-tag"]')).toBeNull();
      // Design items read their previews (#290, covered in question-design-previews.spec.ts); one read per design.
      const designs = golden.filter((item) => item.section === 'design').map((item) => item.number);
      const reads = http.match((request) => request.url.includes(`/projects/${TC.slug}/designs/`));
      expect(reads.map((request) => request.request.url).sort()).toEqual(
        designs.map((number) => `/api/v1/projects/${TC.slug}/designs/${number}`).sort(),
      );
    },
  );

  it('Needs you keeps the server order (inbox order, then project), tags each card and counts what waits', async () => {
    const storify = { slug: 'storify', name: 'Storify' };
    const { settle, numbers, root, fixture } = await render(null);
    http
      .expectOne(NEEDS_YOU_ITEMS_URL)
      .flush(
        needsYouBody([
          needsYouItem(TC, 10, { section: 'release', allowedCommands: ['go', 'no-go', 'override'] }),
          needsYouItem(TC, 72),
          needsYouItem(storify, 5),
          needsYouItem(TC, 21, { section: 'owner', allowedCommands: ['done'] }),
        ]),
      );
    await settle();

    expect(numbers()).toEqual([10, 72, 5, 21]);
    expect(
      [...root.querySelectorAll('[data-testid="project-tag"]')].map((tag) => tag.textContent?.trim()),
    ).toEqual(['Team Console', 'Team Console', 'Storify', 'Team Console']);
    expect(leadTextOf(fixture)).toContain('Ждут ответа: 4 · проектов: 2');
  });

  it('answering from Needs you stamps the card, then folds it into a receipt linking the comment', async () => {
    const { settle, root, fixture } = await render(null);
    http.expectOne(NEEDS_YOU_ITEMS_URL).flush(needsYouBody([needsYouItem(TC, 72), needsYouItem(TC, 73)]));
    await settle();

    const approve = root.querySelector('li[data-number="72"] [data-command="approve"]') as HTMLButtonElement;
    approve.focus();
    approve.click();
    await settle();
    http.expectOne(answerUrl(TC.slug, 72)).flush(
      {
        commentId: 9,
        url: 'https://github.com/geeera/team-console/issues/72#issuecomment-9',
        section: 'question',
        command: 'approve',
        replayed: false,
      },
      { status: 201, statusText: 'Created' },
    );
    await settle();
    http.match(NEEDS_YOU_URL).forEach((request) => request.flush({ items: [] }));

    expect(root.querySelector('li[data-number="72"] tc-card')?.classList).toContain('tc-card--stamped');
    expect(root.querySelector('li[data-number="72"] tc-answer-question')).toBeNull();
    expect(root.querySelector('[data-testid="announcement"]')?.textContent).toContain(
      'Ответ на #72 записан: Утвердить',
    );

    await new Promise((resolve) => setTimeout(resolve, STAMP_HOLD_MS + 50));
    await fixture.whenStable();
    await settle();

    const receipt = root.querySelector('li[data-number="72"] tc-receipt') as HTMLElement;
    expect(root.querySelector('li[data-number="72"] tc-question-card')).toBeNull();
    expect(receipt.querySelector('[data-testid="receipt-status"]')?.textContent).toContain('Утверждено');
    expect(receipt.querySelector('tc-chip tc-icon')).not.toBeNull();
    expect(receipt.textContent).toContain('#72');
    expect(receipt.textContent).toContain('ждёт команду');
    expect(receipt.textContent).not.toContain('от вашего имени');
    expect(receipt.querySelector('a')?.getAttribute('href')).toBe(
      'https://github.com/geeera/team-console/issues/72#issuecomment-9',
    );
    expect(document.activeElement).toBe(receipt);
    // «Пульт» (#1182): the ink «Принято» is in the markup in both skins; base.css draws it under the skin only.
    const seal = receipt.querySelector('[data-testid="receipt-seal"]') as HTMLElement;
    expect(seal.classList).toContain('tc-pult-only');
    expect(seal.textContent).toContain('Принято');
    expect(leadTextOf(fixture)).toContain('Ждут ответа: 1');
    expect(root.querySelector('li[data-number="73"] tc-question-card')).not.toBeNull();
  });

  it("reads a member's project as read-only: no answer controls, «Решает владелец аккаунта.» (#1323)", async () => {
    const { root, settle } = await render(null);
    const body = needsYouBody([needsYouItem(TC, 72)]);
    http.expectOne(NEEDS_YOU_ITEMS_URL).flush({
      ...body,
      projects: body.projects.map((project) => ({ ...project, canManage: false })),
    });
    await settle();

    expect(root.querySelector('li[data-number="72"] tc-answer-question')).toBeNull();
    expect(root.querySelector('li[data-number="72"] [data-testid="member-note"]')?.textContent).toContain(
      'Решает владелец аккаунта.',
    );
  });

  describe('as the queue’s source (#1323 slice 3)', () => {
    it('offers the waiting items the caller may answer, in order, and which projects the read covered', async () => {
      const storify = { slug: 'storify', name: 'Storify' };
      const { fixture, settle } = await render(null);
      const list = fixture.debugElement.query(By.directive(QuestionList)).componentInstance as QuestionList;
      expect(list.queueItems()).toEqual([]);
      const body = needsYouBody([needsYouItem(TC, 72), needsYouItem(storify, 5), needsYouItem(TC, 73)]);
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush({
        ...body,
        projects: body.projects.map((project) => ({ ...project, canManage: project.slug !== 'storify' })),
      });
      await settle();

      expect(list.queueItems().map((item) => item.number)).toEqual([72, 73]);
      expect([...list.readSlugs()].sort()).toEqual(['storify', 'team-console']);
      expect(list.loads()).toBe(1);
    });

    it('the receipt of the last answer offers the rest one by one while two or more wait', async () => {
      const { fixture, settle, root } = await render(null);
      const list = fixture.debugElement.query(By.directive(QuestionList)).componentInstance as QuestionList;
      const requested: number[] = [];
      list.queueRequested.subscribe((item) => requested.push(item.number));
      http
        .expectOne(NEEDS_YOU_ITEMS_URL)
        .flush(needsYouBody([needsYouItem(TC, 72), needsYouItem(TC, 73), needsYouItem(TC, 74)]));
      await settle();

      (root.querySelector('li[data-number="72"] [data-command="approve"]') as HTMLButtonElement).click();
      await settle();
      http
        .expectOne(answerUrl(TC.slug, 72))
        .flush(
          { commentId: 9, url: '', section: 'question', command: 'approve', replayed: false },
          { status: 201, statusText: 'Created' },
        );
      await settle();
      http.match(NEEDS_YOU_URL).forEach((request) => request.flush({ items: [] }));
      await new Promise((resolve) => setTimeout(resolve, STAMP_HOLD_MS + 50));
      await fixture.whenStable();
      await settle();

      const more = root.querySelector(
        'li[data-number="72"] [data-testid="receipt-queue"]',
      ) as HTMLButtonElement;
      expect(more.textContent).toContain('Ещё ждут: 2 — ответить по очереди');
      more.click();
      expect(requested).toEqual([72]);
    });

    it('focusLead() lands on the list once the lead is the page header’s (#1549)', async () => {
      const { fixture, settle, root } = await render(null);
      const list = fixture.debugElement.query(By.directive(QuestionList)).componentInstance as QuestionList;
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush(needsYouBody([needsYouItem(TC, 72)]));
      await settle();
      document.body.appendChild(fixture.nativeElement as HTMLElement);

      list.focusLead();
      expect(document.activeElement).toBe(root.querySelector('.questions__list'));
      (fixture.nativeElement as HTMLElement).remove();
    });
  });

  it("an option card's receipt says «Решено» and what changed (#1323)", async () => {
    const { root, settle } = await render(null);
    const answers = TestBed.inject(AnsweredItems);
    answers.record({
      slug: TC.slug,
      number: 72,
      command: 'approve',
      url: 'https://github.com/geeera/team-console/issues/72#issuecomment-1',
      answeredAt: new Date().toISOString(),
      decided: { changes: [{ number: 2, letter: 'b' }] },
    });
    http.expectOne(NEEDS_YOU_ITEMS_URL).flush(needsYouBody([needsYouItem(TC, 72)]));
    await settle();

    expect(root.querySelector('[data-testid="receipt-status"]')?.textContent).toContain('Решено');
    expect(root.querySelector('[data-testid="receipt-decided"]')?.textContent).toContain(
      'Изменено: вопрос 2 — (b)',
    );
  });

  it('a release answered /go is sealed with the day (#361); an approved question gets the plain stamp', async () => {
    const { settle, root, fixture } = await render(null);
    http
      .expectOne(NEEDS_YOU_ITEMS_URL)
      .flush(
        needsYouBody([
          needsYouItem(TC, 10, { section: 'release', allowedCommands: ['go', 'no-go', 'override'] }),
          needsYouItem(TC, 72),
        ]),
      );
    await settle();

    // Now: an answer older than the TTL is not remembered.
    const answeredAt = new Date().toISOString();
    const answers = TestBed.inject(AnsweredItems);
    const url = 'https://example.test/issues/1#c';
    answers.record({ slug: TC.slug, number: 10, command: 'go', url, answeredAt });
    answers.record({ slug: TC.slug, number: 72, command: 'approve', url, answeredAt });
    for (const [number, command, section] of [
      [10, 'go', 'release'],
      [72, 'approve', 'question'],
    ] as const) {
      const row = fixture.debugElement.query(By.css(`li[data-number="${number}"] tc-answer-question`));
      const card = fixture.debugElement.query(By.css(`li[data-number="${number}"] tc-question-card`));
      row.triggerEventHandler('answered', {
        item: card.componentInstance.item(),
        response: { commentId: 1, url, section, command, replayed: false },
        changes: null,
      });
    }
    await settle();

    expect(
      root.querySelector('li[data-number="10"] .tc-card__stamp--seal .tc-card__seal-text')?.textContent,
    ).toBe(`В релиз · ${localShortDayOf(answeredAt)}`);
    expect(root.querySelector('li[data-number="72"] .tc-card__stamp')).not.toBeNull();
    expect(root.querySelector('li[data-number="72"] .tc-card__stamp--seal')).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, STAMP_HOLD_MS + 50));
  });

  it('an answered item still listed after a reload shows its receipt; one GitHub dropped is forgotten', async () => {
    const { settle, root, fixture } = await render(TC);
    TestBed.inject(AnsweredItems).record({
      slug: TC.slug,
      number: 72,
      command: 'reject',
      url: 'https://github.com/geeera/team-console/issues/72#issuecomment-1',
      answeredAt: new Date().toISOString(),
    });
    TestBed.inject(AnsweredItems).record({
      slug: TC.slug,
      number: 80,
      command: 'approve',
      url: 'https://github.com/geeera/team-console/issues/80#issuecomment-2',
      answeredAt: new Date().toISOString(),
    });
    const item = { ...needsYouItem(TC, 72), body: '' };
    http.expectOne(projectQuestionsUrl(TC.slug)).flush({ items: [item] });
    await settle();
    await fixture.whenStable();

    expect(root.querySelector('li[data-number="72"] tc-receipt')?.classList).toContain(
      'tc-receipt--negative',
    );
    expect(TestBed.inject(AnsweredItems).has(TC.slug, 80)).toBe(false);
  });

  describe('receipts', () => {
    const answer = (number: number) => ({
      slug: TC.slug,
      number,
      command: 'approve' as const,
      url: `https://github.com/geeera/team-console/issues/${number}#issuecomment-1`,
      answeredAt: new Date().toISOString(),
    });
    const context = {
      summary: 'Кратко по-русски',
      question: null,
      why: null,
      ifApproved: null,
      ifRejected: null,
      costAndRisk: null,
      structured: true,
    };

    it('titles the receipt with the ru summary, else the GitHub title as a muted line', async () => {
      const { settle, root, fixture } = await render(TC);
      TestBed.inject(AnsweredItems).record(answer(72));
      TestBed.inject(AnsweredItems).record(answer(73));
      http.expectOne(projectQuestionsUrl(TC.slug)).flush({
        items: [
          { ...needsYouItem(TC, 72, { context }), body: '' },
          { ...needsYouItem(TC, 73), body: '' },
        ],
      });
      await settle();
      await fixture.whenStable();

      const withSummary = root.querySelector('li[data-number="72"] [tc-receipt-detail]') as HTMLElement;
      expect(withSummary.textContent?.trim()).toBe('Кратко по-русски');
      expect(withSummary.classList).not.toContain('questions__receipt-fallback');
      const fallback = root.querySelector('li[data-number="73"] [tc-receipt-detail]') as HTMLElement;
      expect(fallback.textContent?.trim()).toBe('Item 73');
      expect(fallback.classList).toContain('questions__receipt-fallback');
    });

    it('lists no receipts where showReceipts is off, but still lists what waits', async () => {
      const { settle, root, fixture } = await render(TC);
      fixture.componentInstance.showReceipts.set(false);
      TestBed.inject(AnsweredItems).record(answer(72));
      http.expectOne(projectQuestionsUrl(TC.slug)).flush({
        items: [
          { ...needsYouItem(TC, 72), body: '' },
          { ...needsYouItem(TC, 73), body: '' },
        ],
      });
      await settle();
      await fixture.whenStable();

      expect(root.querySelector('tc-receipt')).toBeNull();
      expect(root.querySelector('li[data-number="72"]')).toBeNull();
      expect(root.querySelector('li[data-number="73"] tc-question-card')).not.toBeNull();
    });
  });

  describe('batch exit (#248)', () => {
    const batchAnswer = (number: number) => ({
      slug: TC.slug,
      number,
      command: 'approve' as const,
      url: '',
      answeredAt: new Date().toISOString(),
      batch: true,
    });
    const questionItem = (number: number): QuestionItem => ({
      project: TC,
      section: 'question',
      number,
      title: `Item ${number}`,
      url: null,
      ask: null,
      body: null,
      authorTrusted: true,
      allowedCommands: ['approve', 'reject'],
      category: null,
      categories: [],
      recommendation: null,
      context: null,
    });
    it('keeps an approved card until its staggered exit ends, ordered by --i, then drops it (#248)', async () => {
      const { settle, root, fixture } = await render(TC);
      http.expectOne(projectQuestionsUrl(TC.slug)).flush({
        items: [needsYouItem(TC, 72), needsYouItem(TC, 73), needsYouItem(TC, 74)].map((item) => ({
          ...item,
          body: '',
        })),
      });
      await settle();

      TestBed.inject(AnsweredItems).record(batchAnswer(72));
      TestBed.inject(AnsweredItems).record(batchAnswer(73));
      await settle();

      // #220's default: a batch answer leaves the list at once until something asks it to fold out.
      expect(root.querySelector('li[data-number="72"]')).toBeNull();
      expect(root.querySelector('li[data-number="73"]')).toBeNull();
      expect(root.querySelector('li[data-number="74"] tc-question-card')).not.toBeNull();

      const list = fixture.debugElement.query(By.directive(QuestionList)).componentInstance as QuestionList;
      list.foldOutBatch([questionItem(72), questionItem(73)]);
      await settle();

      const row72 = root.querySelector('li[data-number="72"]') as HTMLElement;
      const row73 = root.querySelector('li[data-number="73"]') as HTMLElement;
      expect(row72.querySelector('tc-question-card')).not.toBeNull();
      expect(row72.classList).toContain('m-leave-slide');
      expect(row73.classList).toContain('m-leave-slide');
      expect(row72.style.getPropertyValue('--i')).toBe('0');
      expect(row73.style.getPropertyValue('--i')).toBe('1');

      row72.dispatchEvent(new Event('animationend', { bubbles: true }));
      row73.dispatchEvent(new Event('animationend', { bubbles: true }));
      await settle();

      expect(root.querySelector('li[data-number="72"]')).toBeNull();
      expect(root.querySelector('li[data-number="73"]')).toBeNull();
      expect(root.querySelector('li[data-number="74"] tc-question-card')).not.toBeNull();
    });

    it('caps the stagger place at the shared --stagger-max, like .m-stagger (#248)', async () => {
      const numbers = Array.from({ length: 9 }, (_unused, index) => 100 + index);
      const { settle, root, fixture } = await render(TC);
      http.expectOne(projectQuestionsUrl(TC.slug)).flush({
        items: numbers.map((number) => ({ ...needsYouItem(TC, number), body: '' })),
      });
      await settle();

      numbers.forEach((number) => TestBed.inject(AnsweredItems).record(batchAnswer(number)));
      await settle();

      const list = fixture.debugElement.query(By.directive(QuestionList)).componentInstance as QuestionList;
      list.foldOutBatch(numbers.map((number) => questionItem(number)));
      await settle();

      const last = root.querySelector(`li[data-number="${String(numbers[8])}"]`) as HTMLElement;
      const secondLast = root.querySelector(`li[data-number="${String(numbers[7])}"]`) as HTMLElement;
      expect(last.style.getPropertyValue('--i')).toBe('7');
      expect(secondLast.style.getPropertyValue('--i')).toBe('7');

      numbers.forEach((number) =>
        root
          .querySelector(`li[data-number="${String(number)}"]`)
          ?.dispatchEvent(new Event('animationend', { bubbles: true })),
      );
      await settle();
      numbers.forEach((number) =>
        expect(root.querySelector(`li[data-number="${String(number)}"]`)).toBeNull(),
      );
    });
  });

  it('shows the shared error block when the list cannot be read, and Retry reads it again', async () => {
    const { settle, root } = await render(null);
    http.expectOne(NEEDS_YOU_ITEMS_URL).flush({ title: 'down' }, { status: 503, statusText: 'Unavailable' });
    await settle();

    const block = root.querySelector('[data-testid="load-error"]') as HTMLElement;
    expect(block.getAttribute('role')).toBe('alert');
    expect(block.textContent).toContain('Не удалось загрузить вопросы');
    (block.querySelector('button') as HTMLButtonElement).click();
    await settle();
    http.expectOne(NEEDS_YOU_ITEMS_URL).flush(needsYouBody([]));
    await settle();

    expect(root.querySelector('[data-testid="caught-up"]')?.textContent).toContain('Всё отвечено');
  });

  describe('nothing waits (#1423 C1, C3)', () => {
    const READ_PROJECT: OverviewProject = {
      kind: 'read',
      slug: 'team-console',
      name: 'Team Console',
      team: 'running',
      sprint: { number: 3, title: 'Sprint 03', dueOn: '2026-10-16', planned: 8, shipped: 3 },
      needsYou: [],
      setup: false,
      setupUrl: null,
      snooze: { snoozed: false },
      goal: null,
    };

    it('«Ждут вас» is caught up: why, and one line per team from the All projects read', async () => {
      const { settle, root } = await render(null);
      overviewLoad.mockResolvedValue({
        projects: [
          READ_PROJECT,
          { kind: 'failed', slug: 'broken', name: 'Broken', problem: 'github-app-not-installed' },
        ],
        merged: null,
      });
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush(needsYouBody([]));
      await settle();

      const panel = root.querySelector('[data-testid="caught-up"]') as HTMLElement;
      expect(panel.classList).toContain('tc-state-block--start');
      // «Всё отвечено» heads the panel; «Что делают команды» is a section under it.
      const heading = panel.querySelector('[role="heading"]') as HTMLElement;
      expect(heading.getAttribute('aria-level')).toBe('2');
      expect(heading.textContent?.trim()).toBe('Всё отвечено');
      expect(panel.querySelector('h3#caught-up-teams')).not.toBeNull();
      expect(panel.textContent).toContain('Всё отвечено');
      expect(panel.textContent).toContain('Ни один проект не ждёт вашего ответа.');
      expect(panel.querySelector('[data-testid="desk-stamp"]')).toBeNull();
      // The rows themselves are CaughtUpTeams' own (`caught-up-teams.spec.ts`).
      expect(panel.querySelectorAll('[data-testid="caught-up-teams"] tc-list-row')).toHaveLength(1);
    });

    it('says so in one quiet line when the teams cannot be read', async () => {
      const { settle, root } = await render(null);
      overviewLoad.mockRejectedValue(new HttpErrorResponse({ status: 503 }));
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush(needsYouBody([]));
      await settle();

      expect(root.querySelector('[data-testid="caught-up-teams-failed"]')?.textContent).toContain(
        'Не удалось прочитать, чем заняты команды.',
      );
      expect(root.querySelector('[data-testid="caught-up"]')?.textContent).toContain('Всё отвечено');
    });

    it('one project’s empty Questions offers its PM chat, and claims nothing about the team before the poll', async () => {
      const { settle, root } = await render(TC);
      http.expectOne(projectQuestionsUrl(TC.slug)).flush({ items: [] });
      await settle();

      const empty = root.querySelector('[data-testid="empty"]') as HTMLElement;
      expect(empty.classList).toContain('tc-state-block--start');
      expect(empty.textContent).toContain('В этом проекте от вас ничего не нужно');
      expect(empty.textContent).not.toContain('Команды работают');
      expect(empty.querySelector('[data-testid="empty-action"]')?.getAttribute('href')).toBe(
        '/p/team-console/chat',
      );
      expect(root.querySelector('[data-testid="caught-up-teams"]')).toBeNull();
    });

    it('one project’s empty Questions puts an unfinished setup first, never «Команды работают» (C3)', async () => {
      const { settle, root } = await render(TC);
      const counts = TestBed.inject(NeedsYouCounts);
      const polled = counts.refresh();
      http.expectOne(NEEDS_YOU_URL).flush({
        items: [],
        projects: [{ slug: TC.slug, setup: true, setupUrl: null }],
        omittedProjects: [],
      });
      await polled;
      http.expectOne(projectQuestionsUrl(TC.slug)).flush({ items: [] });
      await settle();

      const empty = root.querySelector('[data-testid="empty"]') as HTMLElement;
      expect(empty.dataset['health']).toBe('setup');
      expect(empty.textContent).toContain('Вопросов нет, но проекту нужна настройка');
      expect(empty.textContent).not.toContain('Команды работают');
      expect(empty.querySelector('[data-testid="empty-setup"]')?.getAttribute('href')).toBe(
        '/settings/projects/team-console',
      );
    });

    it.each([
      ['https://github.com/acme/tc/issues/7', '/settings/projects/team-console'],
      ['https://github.com.evil.example/x', '/settings/projects/team-console'],
      ['https://user@github.com/acme', '/settings/projects/team-console'],
    ])(
      'opens the console checklist whatever setup page %s the server names (#1545 P2-1)',
      async (setupUrl, href) => {
        const { settle, root } = await render(TC);
        const counts = TestBed.inject(NeedsYouCounts);
        const polled = counts.refresh();
        http.expectOne(NEEDS_YOU_URL).flush({
          items: [],
          projects: [{ slug: TC.slug, setup: true, setupUrl }],
          omittedProjects: [],
        });
        await polled;
        http.expectOne(projectQuestionsUrl(TC.slug)).flush({ items: [] });
        await settle();
        expect(root.querySelector('[data-testid="empty-setup"]')?.getAttribute('href')).toBe(href);
      },
    );

    it('one project’s empty Questions says a paused, failing or budget-held team, with where to act (C3, #1423 S9a)', async () => {
      const { settle, root } = await render(TC);
      const counts = TestBed.inject(NeedsYouCounts);
      const polled = counts.refresh();
      http.expectOne(NEEDS_YOU_URL).flush({ items: [], projects: [], omittedProjects: [] });
      await polled;
      http.expectOne(projectQuestionsUrl(TC.slug)).flush({ items: [] });
      const team = TestBed.inject(TeamStatusStore);
      team.slug.set(TC.slug);
      const cases = [
        ['paused-by-owner', 'paused', 'Вопросов нет: команда на паузе', '/p/team-console/board?tab=runs'],
        ['paused-by-team', 'failing', 'команда остановилась после сбоев', '/p/team-console/board?tab=runs'],
        [
          'paused-by-budget',
          'budget',
          'бюджет месяца исчерпан',
          '/settings/projects/team-console/team?focus=budget',
        ],
      ] as const;
      for (const [state, health, words, href] of cases) {
        team.status.set({ state } as TeamStatusDto);
        await settle();
        const empty = root.querySelector('[data-testid="empty"]') as HTMLElement;
        expect(empty.dataset['health']).toBe(health);
        expect(empty.textContent).toContain(words);
        expect(empty.textContent).not.toContain('Команды работают');
        expect(empty.querySelector('[data-testid="empty-hold-action"]')?.getAttribute('href')).toBe(href);
      }
      // Another project's status says nothing about this one: the neutral hint, never «Команды работают».
      team.slug.set('other');
      await settle();
      const other = root.querySelector('[data-testid="empty"]')?.textContent ?? '';
      expect(other).toContain(NEUTRAL_HINT);
      expect(other).not.toContain('Команды работают');
    });

    it('one console-tracker project’s empty Questions never says «at work» while idle or without a runner (#1545 P1-1)', async () => {
      const { settle, root } = await render(TC);
      const counts = TestBed.inject(NeedsYouCounts);
      const polled = counts.refresh();
      http.expectOne(NEEDS_YOU_URL).flush({ items: [], projects: [], omittedProjects: [] });
      await polled;
      http.expectOne(projectQuestionsUrl(TC.slug)).flush({ items: [] });
      const team = TestBed.inject(TeamStatusStore);
      team.slug.set(TC.slug);
      const cases = [
        [
          { activity: 'idle', runnerAvailability: 'ready' },
          'idle',
          'команда сейчас не работает',
          '/p/team-console/board?tab=runs',
        ],
        [
          { activity: 'working', runnerAvailability: 'offline' },
          'runnerOffline',
          'раннер не в сети',
          '/settings/runners',
        ],
        [
          { activity: 'idle', runnerAvailability: 'none' },
          'noRunner',
          'у проекта нет раннера',
          '/settings/runners',
        ],
        [
          { activity: 'working', runnerAvailability: 'paused' },
          'runnerPaused',
          'раннер на паузе',
          '/settings/runners',
        ],
        [
          { activity: 'working', runnerAvailability: 'limited' },
          'runnerLimited',
          'раннер упёрся в лимит',
          '/settings/runners',
        ],
      ] as const;
      for (const [consoleTeam, health, words, href] of cases) {
        team.status.set({ state: 'running', consoleTeam } as TeamStatusDto);
        await settle();
        const empty = root.querySelector('[data-testid="empty"]') as HTMLElement;
        expect(empty.dataset['health']).toBe(health);
        expect(empty.textContent).toContain(words);
        expect(empty.textContent).not.toContain('Команды работают');
        expect(empty.querySelector('[data-testid="empty-hold-action"]')?.getAttribute('href')).toBe(href);
      }
      // A run on with a runner to take it is the team at work.
      team.status.set({
        state: 'running',
        consoleTeam: { activity: 'working', runnerAvailability: 'ready' },
      } as TeamStatusDto);
      await settle();
      expect(root.querySelector('[data-testid="empty"]')?.textContent).toContain('Команды работают');
    });

    it('one project that is set up says the team is at work once the poll and its team status both know it', async () => {
      const { settle, root } = await render(TC);
      const counts = TestBed.inject(NeedsYouCounts);
      const polled = counts.refresh();
      http.expectOne(NEEDS_YOU_URL).flush({ items: [], projects: [], omittedProjects: [] });
      await polled;
      http.expectOne(projectQuestionsUrl(TC.slug)).flush({ items: [] });
      const team = TestBed.inject(TeamStatusStore);
      team.slug.set(TC.slug);
      team.status.set({ state: 'running' } as TeamStatusDto);
      await settle();

      expect(root.querySelector('[data-testid="empty"]')?.textContent).toContain('Команды работают');
    });

    it('keeps the neutral hint while the team status is unread, and for good when its read failed (C3, #1423 S9b)', async () => {
      const { settle, root } = await render(TC);
      const counts = TestBed.inject(NeedsYouCounts);
      const polled = counts.refresh();
      http.expectOne(NEEDS_YOU_URL).flush({ items: [], projects: [], omittedProjects: [] });
      await polled;
      http.expectOne(projectQuestionsUrl(TC.slug)).flush({ items: [] });
      const team = TestBed.inject(TeamStatusStore);
      const reading = team.load(TC.slug);
      await settle();
      const text = (): string => root.querySelector('[data-testid="empty"]')?.textContent ?? '';
      expect(text()).toContain(NEUTRAL_HINT);
      expect(text()).not.toContain('Команды работают');

      http.expectOne(teamStatusUrl(TC.slug)).flush({ type: 'x' }, { status: 503, statusText: 'Unavailable' });
      await reading;
      await settle();
      expect(team.phase()).toBe('error');
      expect(text()).toContain(NEUTRAL_HINT);
      expect(text()).not.toContain('Команды работают');
    });
  });

  it('a response of the wrong shape is an error, not a half-rendered list', async () => {
    const { settle, root } = await render(null);
    http.expectOne(NEEDS_YOU_ITEMS_URL).flush({ items: [{ project: 'tc' }] });
    await settle();

    expect(root.querySelector('[data-testid="load-error"]')).not.toBeNull();
    expect(root.querySelector('tc-question-card')).toBeNull();
  });

  it('names the projects it could not read, and those left unread, which it can ask for again', async () => {
    const { settle, root } = await render(null);
    const body = needsYouBody([needsYouItem(TC, 72)]);
    http.expectOne(NEEDS_YOU_ITEMS_URL).flush({
      ...body,
      projects: [
        ...body.projects,
        {
          slug: 'broken',
          name: 'Broken',
          setup: false,
          setupUrl: null,
          paused: false,
          pausedUrl: null,
          problem: { type: 'github-app-not-installed', title: 'x', status: 409 },
        },
      ],
      omittedProjects: [{ slug: 'seventh', name: 'Seventh' }],
    });
    await settle();

    expect(root.querySelector('[data-testid="project-problem"]')?.textContent).toContain(
      'Broken: вопросы не прочитаны — приложение консоли не установлено в репозитории',
    );
    expect(root.querySelector('[data-testid="omitted"]')?.textContent).toContain('Seventh');
    expect(root.querySelectorAll('tc-question-card')).toHaveLength(1);

    root.querySelector<HTMLButtonElement>('[data-testid="omitted-load"]')?.click();
    http.expectOne(NEEDS_YOU_ITEMS_URL).flush(body);
    await settle();
    expect(root.querySelector('[data-testid="omitted"]')).toBeNull();
  });

  it('names a project whose console app has new permissions to accept (#792)', async () => {
    const { settle, root } = await render(null);
    const body = needsYouBody([needsYouItem(TC, 72)]);
    http.expectOne(NEEDS_YOU_ITEMS_URL).flush({
      ...body,
      projects: [
        ...body.projects,
        {
          slug: 'broken',
          name: 'Broken',
          setup: false,
          setupUrl: null,
          paused: false,
          pausedUrl: null,
          problem: { type: 'github-permission-not-accepted', title: 'x', status: 409 },
        },
      ],
    });
    await settle();

    expect(root.querySelector('[data-testid="project-problem"]')?.textContent).toContain(
      'Broken: вопросы не прочитаны — новые разрешения приложения консоли не приняты на GitHub',
    );
  });

  describe('projects that need the owner outside a card (#205)', () => {
    const CHECKLIST = 'https://github.com/geeera/private-product/blob/HEAD/.product-team/owner-checklist.md';
    const PRIVATE = {
      slug: 'private-product',
      name: 'private-product',
      setup: true,
      setupUrl: CHECKLIST,
      paused: false,
      pausedUrl: null,
      problem: null,
    };
    const BROKEN = {
      slug: 'broken',
      name: 'Broken',
      setup: false,
      setupUrl: null,
      paused: false,
      pausedUrl: null,
      problem: { type: 'github-app-not-installed', title: 'x', status: 409 },
    };

    it('a project that needs setup is a Banner row above the cards opening its console checklist (#1545 P2-1)', async () => {
      const { settle, root, fixture } = await render(null);
      const body = needsYouBody([needsYouItem(TC, 72)]);
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush({ ...body, projects: [...body.projects, PRIVATE] });
      await settle();

      const rows = root.querySelectorAll<HTMLAnchorElement>('[data-testid="project-setup"]');
      expect(rows).toHaveLength(1);
      const row = rows[0] as HTMLAnchorElement;
      expect(row.classList).toContain('tc-banner');
      expect(row.classList).toContain('tc-banner--warning');
      expect(row.dataset['project']).toBe('private-product');
      expect(row.getAttribute('href')).toBe('/settings/projects/private-product');
      expect(row.target).toBe('');
      expect(row.textContent?.replace(/\s+/g, ' ').trim()).toBe('private-product: нужна настройка');
      expect(root.querySelector('[data-testid="project-attention"]')?.getAttribute('aria-label')).toBe(
        'Проекты, которые ждут вас',
      );
      // Above the cards, and counted in the summary line.
      const list = root.querySelector('.questions__list') as HTMLElement;
      expect(row.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(leadTextOf(fixture)).toContain('Ждут ответа: 1 · проектов: 2');
    });

    it('a setup link that is not a github.com page opens the project’s settings instead', async () => {
      const { settle, root } = await render(null);
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush({
        ...needsYouBody([]),
        projects: [{ ...PRIVATE, setupUrl: 'https://evil.example/checklist' }],
      });
      await settle();

      const row = root.querySelector('[data-testid="project-setup"]') as HTMLAnchorElement;
      expect(row.getAttribute('href')).toBe('/settings/projects/private-product');
      expect(row.target).toBe('');
    });

    it('a project whose inbox could not be read is a row linking to its settings', async () => {
      const { settle, root } = await render(null);
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush({ ...needsYouBody([]), projects: [BROKEN] });
      await settle();

      const row = root.querySelector('[data-testid="project-problem"]') as HTMLAnchorElement;
      expect(row.tagName).toBe('A');
      expect(row.classList).toContain('tc-banner');
      expect(row.getAttribute('href')).toBe('/settings/projects/broken');
    });

    it('with no questions, the rows sit inside «Всё отвечено» as its actionable context (#1423 C1)', async () => {
      const { settle, root } = await render(null);
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush({ ...needsYouBody([]), projects: [PRIVATE, BROKEN] });
      await settle();

      expect(root.querySelectorAll('.questions__attention > li')).toHaveLength(2);
      expect(root.querySelector('.questions__list')).toBeNull();
      expectCaughtUpWithRows(root);
    });

    it('when no project needs setup, nothing extra is shown', async () => {
      const { settle, root, fixture } = await render(null);
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush(needsYouBody([]));
      await settle();

      expect(root.querySelector('[data-testid="project-attention"]')).toBeNull();
      expect(leadOf(fixture)).toBeNull();
      expect(root.querySelector('[data-testid="caught-up"]')).not.toBeNull();
    });

    it('one project’s Questions never shows the cross-project rows', async () => {
      const { settle, root } = await render(TC);
      http.expectOne(projectQuestionsUrl(TC.slug)).flush({ items: [] });
      await settle();

      expect(root.querySelector('[data-testid="project-attention"]')).toBeNull();
    });
  });

  describe('a team the budget stopped (#684)', () => {
    const STOPPED = {
      slug: 'acme',
      name: 'Acme',
      setup: false,
      setupUrl: null,
      paused: false,
      pausedUrl: null,
      problem: null,
      budgetStop: { month: '2026-11', spentUsd: 200, budgetUsd: 200, stoppedAt: '2026-11-16T10:00:00.000Z' },
    };

    it('is one row above the cards, never the empty state, and the list reads again once it is lifted', async () => {
      const { settle, root } = await render(null);
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush({ ...needsYouBody([]), projects: [STOPPED] });
      await settle();

      const rows = root.querySelectorAll('[data-testid="project-attention"] [data-testid="budget-stop"]');
      expect(rows).toHaveLength(1);
      expect(rows[0]?.querySelector('h2')?.textContent?.trim()).toBe('Бюджет исчерпан — Acme');
      expectCaughtUpWithRows(root);

      // Resume this month: one confirm, the resume, then Needs you is read again and the row is gone.
      (root.querySelector('[data-testid="budget-resume"]') as HTMLButtonElement).click();
      await settle();
      const overlay = document.querySelector('.cdk-overlay-container') as HTMLElement;
      (overlay.querySelector('.tc-confirm__ok') as HTMLButtonElement).click();
      await settle();
      http.expectOne('/api/v1/projects/acme/team/resume').flush({}, { status: 201, statusText: 'Created' });
      await settle();
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush(needsYouBody([]));
      await settle();
      expect(root.querySelector('[data-testid="budget-stop"]')).toBeNull();
      expect(root.querySelector('[data-testid="caught-up"]')).not.toBeNull();
      overlay.remove();
    });

    it('passes the server’s canManage through: a member sees the row without the owner-only actions (#735)', async () => {
      const { settle, root } = await render(null);
      http
        .expectOne(NEEDS_YOU_ITEMS_URL)
        .flush({ ...needsYouBody([]), projects: [{ ...STOPPED, canManage: false }] });
      await settle();

      expect(root.querySelector('[data-testid="budget-resume"]')).toBeNull();
      expect(root.querySelector('[data-testid="budget-raise"]')).toBeNull();
      expect(root.querySelector('[data-testid="budget-stop-readonly"]')).not.toBeNull();
    });
  });

  describe('jobs the account’s entitlement holds back (#746, max_concurrency 0)', () => {
    it('is one plain row above the cards that says why, never the empty state', async () => {
      const { settle, root } = await render(null);
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush({
        ...needsYouBody([]),
        projects: [
          {
            slug: 'acme',
            name: 'Acme',
            setup: false,
            setupUrl: null,
            paused: false,
            pausedUrl: null,
            problem: null,
            concurrencyStop: { queuedJobs: 2 },
          },
        ],
      });
      await settle();

      const rows = root.querySelectorAll(
        '[data-testid="project-attention"] [data-testid="concurrency-stop"]',
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
        'Acme: задания не запускаются — тариф аккаунта не допускает ни одного задания одновременно. В очереди: 2. Этот лимит меняет оператор консоли.',
      );
      // Nothing to press: the operator, not the owner, lifts it.
      expect(rows[0]?.querySelector('a, button')).toBeNull();
      expectCaughtUpWithRows(root);
    });
  });
  describe('an Actions project whose workflow drifted (#874)', () => {
    const project = (actionsDrift: { drift: string; checkedAt: string }) => ({
      slug: 'acme',
      name: 'Acme',
      setup: false,
      setupUrl: null,
      paused: false,
      pausedUrl: null,
      problem: null,
      actionsDrift,
    });

    it('a broken file is one danger row to the project’s Actions setup page, with when it was checked', async () => {
      const { settle, root } = await render(null);
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush({
        ...needsYouBody([]),
        projects: [project({ drift: 'modified', checkedAt: '2026-11-20T09:00:00.000Z' })],
      });
      await settle();

      const rows = root.querySelectorAll('[data-testid="project-attention"] [data-testid="actions-drift"]');
      expect(rows).toHaveLength(1);
      const row = rows[0] as HTMLAnchorElement;
      expect(row.getAttribute('href')).toBe('/settings/projects/acme/actions');
      expect(row.classList).toContain('tc-banner--danger');
      expect(row.textContent).toContain('Acme: запуск на GitHub Actions сломался — проверьте настройку');
      expect(row.querySelector('[data-testid="actions-drift-checked"]')?.textContent).toMatch(
        /^Проверено 20 ноября в \d{2}:\d{2}$/,
      );
      expectCaughtUpWithRows(root);
    });

    it('an older release is a warning that asks for an update, not a breakage', async () => {
      const { settle, root } = await render(null);
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush({
        ...needsYouBody([]),
        projects: [project({ drift: 'release', checkedAt: '2026-11-20T09:00:00.000Z' })],
      });
      await settle();

      const row = root.querySelector('[data-testid="actions-drift"]') as HTMLAnchorElement;
      expect(row.classList).toContain('tc-banner--warning');
      expect(row.textContent).toContain(
        'Acme: для GitHub Actions есть новая версия workflow — проверьте настройку',
      );
    });
  });

  describe('a stall the runner escalated (#1320 S3)', () => {
    const ACME = {
      slug: 'acme',
      name: 'Acme',
      setup: false,
      setupUrl: null,
      paused: false,
      pausedUrl: null,
      problem: null,
    };
    const WAIT = {
      runId: '01M6YSNJ00000000000000R001',
      steps: 3,
      reason: 'next-missing',
      since: '2026-12-10T11:00:00.000Z',
    };
    const STALLED = {
      jobId: '01M6YSNJ00000000000000J001',
      kind: 'slot-dev',
      nudges: 2,
      since: '2026-12-10T11:05:00.000Z',
    };

    it('the wait row says the stall sentence, not «обновите раннер», with Continue and Open the run', async () => {
      const { settle, root } = await render(null);
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush({
        ...needsYouBody([]),
        projects: [{ ...ACME, orchestrationWait: { ...WAIT, stall: { nudges: 2 } } }],
      });
      await settle();

      const row = root.querySelector('[data-testid="orchestration-wait"]') as HTMLElement;
      const body = row.querySelector('[data-testid="orchestration-wait-body"]')?.textContent?.trim();
      expect(body).toBe(
        'Шаг 3 остановился без плана, хотя раннер напоминал о нём (напоминаний: 2). Посмотрите прогон и продолжите',
      );
      expect(row.querySelector('[data-testid="orchestration-wait-open-run"]')?.getAttribute('href')).toBe(
        '/p/acme/run',
      );
    });

    it('a stalled Run-now job is one row after the waits, counted in the lead, with Run again', async () => {
      const { settle, root } = await render(null);
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush({
        ...needsYouBody([]),
        projects: [
          { ...ACME, orchestrationWait: WAIT },
          { ...ACME, slug: 'storify', name: 'Storify', stalledJob: STALLED },
        ],
      });
      await settle();

      const items = [...root.querySelectorAll('[data-testid="project-attention"] > li')];
      expect(items.map((item) => item.querySelector('[data-testid]')?.getAttribute('data-testid'))).toEqual([
        'orchestration-wait',
        'stalled-job',
      ]);
      const row = root.querySelector('[data-testid="stalled-job"]') as HTMLElement;
      expect(row.getAttribute('data-project')).toBe('storify');
      expect(row.querySelector('h2')?.textContent?.trim()).toBe('Storify');
      expect(row.querySelector('[data-testid="stalled-job-body"]')?.textContent).toContain(
        'Слот разработки остановился без отчёта. Напоминаний раннера: 2.',
      );
      expect(row.querySelector('[data-testid="stalled-job-again"]')).not.toBeNull();
      expectCaughtUpWithRows(root);
    });

    it('Run again queues the kind, announces it, reads the list again and moves focus off the gone row', async () => {
      const { settle, root, fixture } = await render(null);
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush({
        ...needsYouBody([]),
        projects: [
          { ...ACME, stalledJob: STALLED },
          {
            ...ACME,
            slug: 'storify',
            name: 'Storify',
            actionsDrift: { drift: 'release', checkedAt: '2026-12-10T09:00:00.000Z' },
          },
        ],
      });
      await settle();

      (root.querySelector('[data-testid="stalled-job-again"]') as HTMLButtonElement).click();
      await settle();
      const enqueue = http.expectOne('/api/v1/projects/acme/jobs');
      expect(enqueue.request.body).toEqual({ kind: 'slot-dev' });
      enqueue.flush(queuedJobFixture({ projectSlug: 'acme', kind: 'slot-dev' }), {
        status: 201,
        statusText: 'Created',
      });
      await settle();
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush({
        ...needsYouBody([]),
        projects: [
          {
            ...ACME,
            slug: 'storify',
            name: 'Storify',
            actionsDrift: { drift: 'release', checkedAt: '2026-12-10T09:00:00.000Z' },
          },
        ],
      });
      await settle();
      fixture.detectChanges();
      await settle();

      expect(root.querySelector('[data-testid="stalled-job"]')).toBeNull();
      expect(root.querySelector('[data-testid="announcement"]')?.textContent).toBe(
        'Слот разработки: поставлено в очередь.',
      );
      // The next row's first action takes the focus the vanished button had.
      expect(document.activeElement?.getAttribute('data-testid')).toBe('actions-drift');
    });

    it('Run again on the last attention row moves focus to the empty state, never to body', async () => {
      const { settle, root, fixture } = await render(null);
      http
        .expectOne(NEEDS_YOU_ITEMS_URL)
        .flush({ ...needsYouBody([]), projects: [{ ...ACME, stalledJob: STALLED }] });
      await settle();

      (root.querySelector('[data-testid="stalled-job-again"]') as HTMLButtonElement).click();
      await settle();
      http
        .expectOne('/api/v1/projects/acme/jobs')
        .flush(queuedJobFixture({ projectSlug: 'acme', kind: 'slot-dev' }), {
          status: 201,
          statusText: 'Created',
        });
      await settle();
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush({ ...needsYouBody([]), projects: [ACME] });
      await settle();
      fixture.detectChanges();
      await settle();

      expect(root.querySelector('[data-testid="project-attention"]')).toBeNull();
      expect(document.activeElement).not.toBe(document.body);
      expect(root.contains(document.activeElement)).toBe(true);
    });

    it.each([
      ['orchestration-continue', { orchestrationWait: WAIT }, '/api/v1/projects/acme/orchestration/continue'],
      ['stalled-job-again', { stalledJob: STALLED }, '/api/v1/projects/acme/jobs'],
    ])('%s refused because work is stopped has the stop read again (#1559)', async (testId, row, url) => {
      const { settle, root } = await render(null);
      const refresh = vi.spyOn(TestBed.inject(ProjectStops), 'refresh').mockReturnValue();
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush({ ...needsYouBody([]), projects: [{ ...ACME, ...row }] });
      await settle();
      (root.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement).click();
      await settle();
      http
        .expectOne(url)
        .flush(
          { type: problemTypeOf('account-stopped'), title: 'Conflict', status: 409 },
          { status: 409, statusText: 'Conflict' },
        );
      await settle();
      expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('a member gets neither row: the Worker never sends them, and nothing is invented', async () => {
      const { settle, root } = await render(null);
      http.expectOne(NEEDS_YOU_ITEMS_URL).flush({
        ...needsYouBody([]),
        projects: [{ ...ACME, canManage: false }],
      });
      await settle();

      expect(root.querySelector('[data-testid="stalled-job"]')).toBeNull();
      expect(root.querySelector('[data-testid="orchestration-wait"]')).toBeNull();
      expect(root.querySelector('[data-testid="caught-up"]')).not.toBeNull();
    });
  });
});
