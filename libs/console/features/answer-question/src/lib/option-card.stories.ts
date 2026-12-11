import { provideHttpClient } from '@angular/common/http';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  InjectionToken,
} from '@angular/core';
import { provideRouter } from '@angular/router';
import { AnsweredItems, NeedsYouCounts } from '@console/entities/project';
import { QuestionCard, type QuestionItem } from '@console/entities/question';
import { TranslocoService } from '@console/shared/i18n';
import { Sheet } from '@console/shared/ui';
import type { OwnerCategory, OwnerQuestionDto } from '@shared/contracts';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { AnswerQuestion } from './answer-question';
import { AnswerClient, type AnswerFailure, type AnswerResult } from './answer.client';
import {
  DecisionConfirmSheet,
  decisionConfirmTitleKey,
  type DecisionConfirmData,
} from './decision-confirm-sheet';

// #1323 slice 2b: the option card on the real `tc-question-card` + `tc-answer-question`, every state of the UX spec
// §2, §3 and §6 (the design's «Design / 1323 Owner decisions» prototype, now shipped). Phone and Mac come from the
// viewport (the kit Sheet is a bottom sheet under 520 px, a dialog above), theme, skin and language from the toolbar.
// The answer endpoint is scripted per story; nothing is sent.

type Scene =
  | 'card'
  | 'changed'
  | 'sending'
  | 'question-changed'
  | 'already-answered'
  | 'offline'
  | 'member'
  | 'confirm-money'
  | 'confirm-access'
  | 'confirm-legal'
  | 'confirm-release'
  | 'confirm-several'
  | 'confirm-push';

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

const QUESTIONS: readonly OwnerQuestionDto[] = [
  question(1, 'Какое хранилище берём?', [
    'Cloudflare R2, бесплатно до 10 ГБ',
    'Свой SeaweedFS на сервере раннера',
  ]),
  question(2, 'Кто может отвечать с телефона?', ['Только владелец', 'Владелец и approver']),
];

function itemOf(categories: readonly OwnerCategory[]): QuestionItem {
  return {
    project: { slug: 'team-console', name: 'team-console' },
    section: 'question',
    number: 412,
    key: null,
    askId: null,
    title: 'Artifact storage for design previews',
    url: 'https://github.com/geeera/team-console/issues/412',
    ask: null,
    body: null,
    authorTrusted: true,
    allowedCommands: ['approve', 'reject'],
    category: categories[0] ?? 'scope',
    categories: categories.length === 0 ? ['scope'] : categories,
    recommendation: null,
    context: {
      summary: 'Хранилище для артефактов',
      question: null,
      why: 'R2 бесплатно покрывает наш объём, и его не нужно сопровождать самим.',
      ifApproved: 'Превью дизайнов будут храниться 90 дней и открываться с телефона.',
      ifRejected: 'Превью остаются только в PR, как сейчас.',
      costAndRisk: categories.includes('money')
        ? '$5 в месяц. Риск — рост счёта при всплеске трафика.'
        : null,
      structured: true,
    },
    ownerQuestions: QUESTIONS,
    ownerQuestionsRevision: REVISION,
  };
}

const CATEGORIES: Partial<Record<Scene, readonly OwnerCategory[]>> = {
  'confirm-money': ['money'],
  'confirm-access': ['access'],
  'confirm-legal': ['legal'],
  'confirm-release': ['release'],
  'confirm-several': ['money', 'legal'],
};

function failure(kind: AnswerFailure['kind']): AnswerResult {
  const recovery = kind === 'offline' ? 'retry' : 'refresh';
  return {
    ok: false,
    failure: {
      kind,
      recovery,
      retryAfter: null,
      ...(kind === 'offline'
        ? {}
        : {
            refusal: {
              decidedAt: '2026-12-10T11:20:00.000Z',
              url: 'https://github.com/geeera/team-console/issues/412#issuecomment-1',
              categories: [],
            },
          }),
    },
  };
}

/** The scripted endpoint: what the story's one answer gets back. */
class ScriptedClient {
  scene: Scene = 'card';

  submit(): Promise<AnswerResult> {
    switch (this.scene) {
      case 'sending':
        return new Promise<AnswerResult>(() => undefined);
      case 'question-changed':
        return Promise.resolve(failure('question-changed'));
      case 'already-answered':
        return Promise.resolve(failure('already-answered'));
      default:
        return Promise.resolve(failure('offline'));
    }
  }
}

const client = new ScriptedClient();
const SCENE = new InjectionToken<Scene>('option card story scene');

@Component({
  selector: 'tc-option-card-story',
  imports: [AnswerQuestion, QuestionCard],
  template: `
    <main class="tc-page tc-page--cards">
      <tc-question-card [item]="item()" showProject [readOnly]="scene === 'member'">
        <tc-answer-question tc-question-actions [item]="item()" />
      </tc-question-card>
    </main>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class OptionCardStory {
  protected readonly scene = inject(SCENE);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly sheet = inject(Sheet);
  private readonly transloco = inject(TranslocoService);
  protected readonly item = computed(() => itemOf(CATEGORIES[this.scene] ?? []));

  constructor() {
    inject(DestroyRef).onDestroy(() => this.sheet.closeAll());
    afterNextRender(() => void this.play());
  }

  private async play(): Promise<void> {
    const scene = this.scene;
    client.scene = scene;
    const root = this.host.nativeElement;
    // The card renders a few ticks after the story host: wait for its controls before acting on them.
    const click = async (selector: string): Promise<void> => {
      for (let tick = 0; tick < 50; tick += 1) {
        const target = root.querySelector<HTMLElement>(selector);
        if (target !== null) {
          target.click();
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    if (scene === 'confirm-push') {
      // Slice 4's push action on a scope item: the sheet opens with the recommended answer and no effect line.
      this.sheet.open<boolean, DecisionConfirmData>(DecisionConfirmSheet, {
        title: this.transloco.translate(decisionConfirmTitleKey([])),
        role: 'alertdialog',
        data: {
          categories: [],
          questions: QUESTIONS,
          overrides: {},
          comment: '',
          ifApproved: this.item().context?.ifApproved ?? null,
          costAndRisk: null,
          send: () => Promise.resolve(),
        },
      });
      return;
    }
    if (['changed', 'sending', 'offline', 'confirm-access'].includes(scene)) {
      await click('fieldset[data-question="2"] input[data-letter="b"]');
    }
    if (scene !== 'card' && scene !== 'changed' && scene !== 'member') {
      await new Promise((resolve) => setTimeout(resolve, 50));
      await click('[data-command="approve"]');
    }
  }
}

const meta: Meta<OptionCardStory> = {
  component: OptionCardStory,
  title: 'Questions/Option card (#1323)',
  decorators: [
    applicationConfig({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        { provide: AnswerClient, useValue: client },
        { provide: AnsweredItems, useValue: { record: () => undefined } },
        { provide: NeedsYouCounts, useValue: { refresh: () => Promise.resolve() } },
      ],
    }),
  ],
  parameters: { layout: 'fullscreen' },
};
export default meta;

type Story = StoryObj<OptionCardStory>;
// The scene goes in by DI: the renderer assigns args as bare properties, which a signal input does not take.
const scene = (name: Scene): Story => ({
  decorators: [applicationConfig({ providers: [{ provide: SCENE, useValue: name }] })],
});

/** §2: the recommended option preselected on every question; «Как рекомендовано» answers in one tap. */
export const Default = scene('card');
/** §2.3: question 2 changed — «Изменено», «Вернуть (a)», the summary and «Ответить так». */
export const Changed = scene('changed');
/** §6.2: the first tap is in flight; every control is aria-disabled. */
export const Sending = scene('sending');
/** §6.1: the server refused a stale revision — the current text, the selection reset, the comment kept. */
export const QuestionChanged = scene('question-changed');
/** §6.1: this revision was answered elsewhere. */
export const AlreadyAnswered = scene('already-answered');
/** §6.3: offline — the choices are kept and «Повторить» sends the same request. */
export const Offline = scene('offline');
/** §6.5: a member reads the questions and gets «Решает владелец аккаунта.» instead of the answer. */
export const Member = scene('member');
/** §3: money — the danger tone, the effect, the outcome, the cost and the answer. */
export const ConfirmMoney = scene('confirm-money');
/** §3: access with a changed choice — «(рекомендовали (a))». */
export const ConfirmAccess = scene('confirm-access');
/** §3: legal — the default tone. */
export const ConfirmLegal = scene('confirm-legal');
/** §3: release — the default tone. */
export const ConfirmRelease = scene('confirm-release');
/** §2.4: money and legal on one item — both effects are named. */
export const ConfirmSeveral = scene('confirm-several');
/** §5 (slice 4): the push action on a scope item — «Ответить как рекомендовано?», no effect line. */
export const ConfirmFromPush = scene('confirm-push');
