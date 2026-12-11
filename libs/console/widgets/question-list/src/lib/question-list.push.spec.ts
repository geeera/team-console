import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { ANSWERED_ITEMS_STORAGE } from '@console/entities/project';
import type { QuestionArrival } from '@console/entities/push';
import { projectQuestionsUrl } from '@console/entities/question';
import { answerUrl } from '@console/features/answer-question';
import { provideConsoleI18n } from '@console/shared/i18n';
import { Sheet } from '@console/shared/ui';
import type { NeedsYouProjectRef, OwnerQuestionDto, QuestionDto, QuestionsDto } from '@shared/contracts';
import { Subject } from 'rxjs';
import { QuestionList } from './question-list';

/**
 * #1323 slice 4: `…/questions/recommended#n`, the push button «Как рекомендовано». The list rewrites the URL to `#n`,
 * reads the item again and opens the confirmation only on the same option card this owner answers. Nothing is written.
 */

const TC: NeedsYouProjectRef = { slug: 'team-console', name: 'Team Console' };
const REVISION = '4fdbcf007ba5a92712945378e5051f6db059e9303a5135d02d997c944e936e36';
const EDITED = '0000000000000000000000000000000000000000000000000000000000000001';
const QUESTIONS: readonly OwnerQuestionDto[] = [
  {
    number: 1,
    text: 'Which storage do we use?',
    options: [
      { letter: 'a', text: 'Cloudflare R2', recommended: true },
      { letter: 'b', text: 'Self-hosted SeaweedFS', recommended: false },
    ],
  },
];

function optionCard(number: number, overrides: Partial<QuestionDto> = {}): QuestionDto {
  return {
    section: 'question',
    number,
    key: null,
    askId: null,
    title: `Item ${number}`,
    url: `https://github.com/geeera/team-console/issues/${number}`,
    ask: null,
    body: '',
    authorTrusted: true,
    category: 'scope',
    categories: ['scope'],
    recommendation: null,
    context: null,
    allowedCommands: ['approve', 'reject'],
    ownerQuestions: QUESTIONS,
    ownerQuestionsRevision: REVISION,
    ...overrides,
  };
}

@Component({ template: '' })
class Blank {}

@Component({
  imports: [QuestionList],
  template: `<tc-question-list [project]="project" [arrival]="arrival()" [readOnly]="readOnly()" />`,
})
class Host {
  readonly project = TC;
  readonly arrival = signal<QuestionArrival | null>(null);
  readonly readOnly = signal(false);
}

interface SheetCall {
  readonly options: { readonly title: string };
  readonly closed: Subject<unknown>;
}

describe('QuestionList — the push button’s arrival (#1323 slice 4)', () => {
  let http: HttpTestingController;
  let calls: SheetCall[];

  async function tick(): Promise<void> {
    for (let index = 0; index < 5; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  async function arrive(
    first: readonly QuestionDto[],
    reread: readonly QuestionDto[] | null,
    { recommended = true, readOnly = false } = {},
  ) {
    calls = [];
    const sheet = {
      confirm: vi.fn(async () => true),
      open: vi.fn((_content: unknown, options: SheetCall['options']) => {
        const closed = new Subject<unknown>();
        calls.push({ options, closed });
        return { closed };
      }),
    };
    await TestBed.configureTestingModule({
      imports: [Host],
      providers: [
        provideRouter([{ path: 'p/:slug/questions', component: Blank }]),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideConsoleI18n(),
        { provide: Sheet, useValue: sheet },
        { provide: ANSWERED_ITEMS_STORAGE, useValue: { read: () => null, write: () => undefined } },
      ],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    http = TestBed.inject(HttpTestingController);
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/p/team-console/questions');
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.readOnly.set(readOnly);
    fixture.componentInstance.arrival.set({ number: 72, id: 1, recommended });
    document.body.appendChild(fixture.nativeElement as HTMLElement);
    const settle = async (): Promise<void> => {
      await tick();
      await fixture.whenStable();
      await tick();
    };
    await fixture.whenStable();
    http.expectOne(projectQuestionsUrl(TC.slug)).flush({ items: first } satisfies QuestionsDto);
    await settle();
    if (reread !== null) {
      http.expectOne(projectQuestionsUrl(TC.slug)).flush({ items: reread } satisfies QuestionsDto);
      await settle();
    }
    const root = fixture.nativeElement as HTMLElement;
    return { fixture, root, router, settle };
  }

  afterEach(() => {
    http.match(answerUrl(TC.slug, 72)).forEach(() => {
      throw new Error('the arrival wrote an answer');
    });
    http.verify();
    document.body.innerHTML = '';
  });

  it('rewrites the URL to #n, reads the item again and opens «Ответить как рекомендовано?» over the card', async () => {
    const { root, router } = await arrive([optionCard(72)], [optionCard(72)]);

    expect(router.url).toBe('/p/team-console/questions#72');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.options.title).toBe('Ответить как рекомендовано?');
    const primary = root.querySelector('li[data-number="72"] [data-command="approve"]');
    // The sheet returns focus to the card's primary button when it closes.
    expect(document.activeElement).toBe(primary);
    expect(root.querySelector('li[data-number="72"] tc-card')?.classList).toContain('tc-arrival');
  });

  it('opens the category’s sheet for a money item', async () => {
    const money = optionCard(72, { category: 'money', categories: ['money'] });
    await arrive([money], [money]);
    expect(calls[0]?.options.title).toBe('Подтвердите решение о деньгах');
  });

  it('shows «Вопрос изменился» and no sheet when the re-read has other questions', async () => {
    const { root } = await arrive([optionCard(72)], [optionCard(72, { ownerQuestionsRevision: EDITED })]);

    expect(calls).toHaveLength(0);
    const banner = root.querySelector('li[data-number="72"] [data-testid="decision-banner"]');
    expect(banner?.getAttribute('data-banner')).toBe('changed');
    expect(banner?.textContent).toContain('Вопрос изменился');
  });

  it('shows the gone note and no sheet when the item no longer waits', async () => {
    const { root } = await arrive([optionCard(72)], []);

    expect(calls).toHaveLength(0);
    const gone = root.querySelector<HTMLElement>('[data-testid="push-gone"]');
    expect(gone?.textContent).toContain('72');
    expect(document.activeElement).toBe(gone);
  });

  it('shows the card alone when it is no option card any more', async () => {
    const { ownerQuestionsRevision, ...plain } = optionCard(72, { ownerQuestions: null });
    expect(ownerQuestionsRevision, 'the re-read drops the revision with the questions').toBe(REVISION);
    const { root } = await arrive([optionCard(72)], [plain]);

    expect(calls).toHaveLength(0);
    expect(document.activeElement).toBe(root.querySelector('li[data-number="72"] [tc-card-title]'));
  });

  it('a member’s card has no controls, so no sheet', async () => {
    const { root } = await arrive([optionCard(72)], [optionCard(72)], { readOnly: true });

    expect(calls).toHaveLength(0);
    expect(root.querySelector('li[data-number="72"] tc-answer-question')).toBeNull();
    expect(root.querySelector('li[data-number="72"] [data-command]')).toBeNull();
  });

  it('a plain tap reads nothing again and opens no sheet', async () => {
    const { router } = await arrive([optionCard(72)], null, { recommended: false });

    expect(calls).toHaveLength(0);
    expect(router.url).toBe('/p/team-console/questions');
  });
});
