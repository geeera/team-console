import { provideHttpClient } from '@angular/common/http';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  InjectionToken,
  signal,
} from '@angular/core';
import { provideRouter } from '@angular/router';
import { NeedsYouCounts } from '@console/entities/project';
import type { QuestionItem } from '@console/entities/question';
import { AnswerClient, type AnswerResult } from '@console/features/answer-question';
import { Sheet } from '@console/shared/ui';
import type { OwnerQuestionDto } from '@shared/contracts';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { AnswerQueueOpener } from './answer-queue-opener';
import type { AnswerQueueSource } from './answer-queue.model';

// #1323 slice 3: «По очереди» on the real queue, cards and answers, every state of the UX spec §4 — the design's
// «Design / 1323 Owner decisions» queue screens, now shipped. Phone and Mac come from the viewport (the full layer
// under 520 px, the wide dialog above), theme, skin, motion and language from the toolbar. The answer endpoint is
// scripted (every answer is recorded); nothing is sent.

// The kit Storybook's toolbar globals (`.storybook/stories.ts`); repeated here rather than imported across projects.
const darkTheme = { globals: { theme: 'dark' } } satisfies Partial<StoryObj>;
const reducedMotion = { globals: { motion: 'reduce' } } satisfies Partial<StoryObj>;
const phoneViewport = {
  globals: { viewport: { value: 'iphone', isRotated: false } },
} satisfies Partial<StoryObj>;

type Scene = 'card' | 'leave' | 'end-clear' | 'end-skipped';

const REVISION = '4fdbcf007ba5a92712945378e5051f6db059e9303a5135d02d997c944e936e36';

function question(number: number, text: string, options: readonly string[]): OwnerQuestionDto {
  return {
    number,
    text,
    options: options.map((option, index) => ({
      letter: String.fromCharCode(97 + index),
      text: option,
      recommended: index === 0,
    })),
  };
}

function itemOf(
  slug: string,
  number: number,
  summary: string,
  questions: readonly OwnerQuestionDto[],
): QuestionItem {
  return {
    project: { slug, name: slug },
    section: 'question',
    number,
    key: null,
    askId: null,
    title: summary,
    url: `https://github.com/geeera/${slug}/issues/${String(number)}`,
    ask: null,
    body: null,
    authorTrusted: true,
    allowedCommands: ['approve', 'reject'],
    category: 'scope',
    categories: ['scope'],
    recommendation: null,
    context: {
      summary,
      question: null,
      why: 'R2 бесплатно покрывает наш объём, и его не нужно сопровождать самим.',
      ifApproved: 'Превью дизайнов будут храниться 90 дней и открываться с телефона.',
      ifRejected: 'Превью остаются только в PR, как сейчас.',
      costAndRisk: null,
      structured: true,
    },
    ownerQuestions: questions,
    ownerQuestionsRevision: REVISION,
  };
}

const ITEMS: readonly QuestionItem[] = [
  itemOf('team-console', 412, 'Хранилище для артефактов', [
    question(1, 'Какое хранилище берём?', [
      'Cloudflare R2, бесплатно до 10 ГБ',
      'Свой SeaweedFS на сервере раннера',
    ]),
    question(2, 'Кто может отвечать с телефона?', ['Только владелец', 'Владелец и approver']),
  ]),
  itemOf('billing', 88, 'Платный тариф Workers', [
    question(1, 'Переходим на Paid?', ['Да, $5 в месяц', 'Нет, остаёмся на Free']),
  ]),
  itemOf('team-console', 415, 'Регион для базы', [question(1, 'Где держим D1?', ['Европа', 'США'])]),
  itemOf('storify', 31, 'Домен для превью', [
    question(1, 'Какой домен?', ['preview.storify.app', 'storify.dev']),
  ]),
  itemOf('billing', 90, 'Срок хранения счетов', [question(1, 'Сколько храним?', ['7 лет', '3 года'])]),
];
const ARRIVED = itemOf('storify', 33, 'Новый вопрос о тарифе', [
  question(1, 'Берём годовой?', ['Да', 'Нет']),
]);

const RECORDED: AnswerResult = {
  ok: true,
  response: {
    commentId: 1,
    url: 'https://github.com/x',
    section: 'question',
    command: 'approve',
    replayed: false,
  },
};

class StorySource implements AnswerQueueSource {
  readonly queueItems = signal<readonly QuestionItem[]>(ITEMS);
  readonly loads = signal(1);
  readonly readSlugs = signal<ReadonlySet<string>>(new Set(['team-console', 'billing', 'storify']));
  arrive = false;

  reload(): Promise<void> {
    if (this.arrive) {
      this.queueItems.update((items) => [...items, ARRIVED]);
      this.loads.update((count) => count + 1);
      this.arrive = false;
    }
    return Promise.resolve();
  }

  focusLead(): void {
    // The story has no list behind the queue.
  }
}

const SCENE = new InjectionToken<Scene>('answer queue story scene');

@Component({
  selector: 'tc-answer-queue-story',
  template: `<main class="tc-page tc-page--cards"></main>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class AnswerQueueStory {
  private readonly scene = inject(SCENE);
  private readonly opener = inject(AnswerQueueOpener);
  private readonly sheet = inject(Sheet);

  constructor() {
    inject(DestroyRef).onDestroy(() => this.sheet.closeAll());
    afterNextRender(() => void this.play());
  }

  private async play(): Promise<void> {
    const source = new StorySource();
    const scene = this.scene;
    const items =
      scene === 'end-clear' ? ITEMS.slice(0, 1) : scene === 'end-skipped' ? ITEMS.slice(0, 3) : ITEMS;
    source.queueItems.set(items);
    source.arrive = scene === 'end-skipped';
    void this.opener.open(source, items);
    const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
    const click = async (selector: string): Promise<void> => {
      for (let tick = 0; tick < 50; tick += 1) {
        const target = document.querySelector<HTMLElement>(`.cdk-overlay-container ${selector}`);
        if (target !== null) {
          target.click();
          return;
        }
        await wait(20);
      }
    };
    switch (scene) {
      case 'card':
        // The design's «2 из 5»: the first card was skipped.
        await click('[data-testid="queue-skip"]');
        return;
      case 'leave':
        await click('fieldset[data-question="2"] input[data-letter="b"]');
        await wait(50);
        document
          .querySelector('.cdk-overlay-container tc-sheet-container')
          ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
        return;
      case 'end-clear':
        await click('[data-command="approve"]');
        return;
      case 'end-skipped':
        await click('[data-command="approve"]');
        await wait(1000);
        await click('[data-testid="queue-skip"]');
        await wait(50);
        await click('[data-testid="queue-skip"]');
        return;
    }
  }
}

const meta: Meta<AnswerQueueStory> = {
  component: AnswerQueueStory,
  title: 'Questions/Answer queue (#1323)',
  decorators: [
    applicationConfig({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        { provide: AnswerClient, useValue: { submit: () => Promise.resolve(RECORDED) } },
        { provide: NeedsYouCounts, useValue: { refresh: () => Promise.resolve() } },
      ],
    }),
  ],
  parameters: { layout: 'fullscreen' },
};
export default meta;

type Story = StoryObj<AnswerQueueStory>;
// The scene goes in by DI: the renderer assigns args as bare properties, which a signal input does not take.
const scene = (name: Scene, extra: Partial<Story> = {}): Story => ({
  decorators: [applicationConfig({ providers: [{ provide: SCENE, useValue: name }] })],
  ...extra,
});

/** §4.2: «По очереди», «2 из 5», the meter, the card with its answers; «Пропустить» in the footer (Mac). */
export const Card = scene('card');
/** §4.2 on the phone: the full layer — «Закрыть» · «По очереди» with «2 из 5» · «Пропустить». */
export const CardPhone = scene('card', phoneViewport);
/** The phone in the dark. */
export const CardPhoneDark = scene('card', { globals: { ...phoneViewport.globals, ...darkTheme.globals } });
/** §4.4: an unsent choice — «Выйти без ответа?» before the queue closes. */
export const Leave = scene('leave');
/** §4.4: everything answered — the clear desk with its stamp pressed on. */
export const EndClear = scene('end-clear');
/** §4.4 on the phone, reduced motion: the stamp appears without its press, the card swaps without a slide. */
export const EndClearPhoneReducedMotion = scene('end-clear', {
  globals: { ...phoneViewport.globals, ...reducedMotion.globals },
});
/** §4.4: answered 1, skipped 2 — «Пройти пропущенные»; one item arrived meanwhile — «Ответить и на них». */
export const EndSkippedWithArrivals = scene('end-skipped');
/** The same on the phone, dark. */
export const EndSkippedPhoneDark = scene('end-skipped', {
  globals: { ...phoneViewport.globals, ...darkTheme.globals },
});
