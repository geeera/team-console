import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import {
  OrchestrationApi,
  orchestrationRunFixture,
  runJobFixture,
  runningOrchestrationFixture,
  runStepFixture,
} from '@console/entities/orchestration';
import { QuestionsApi, type QuestionItem } from '@console/entities/question';
import { NetworkStatus } from '@console/shared/api';
import type { OrchestrationRunDto } from '@shared/contracts';
import { applicationConfig, moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { ChatRailWaits } from './chat-rail-waits';
import { ChatRailWork } from './chat-rail-work';

/**
 * The chat's rails (#1643, design 1618 §Chat): «Ждут вашего решения» and «В работе» beside the conversation, in each
 * of their states. Their reads are faked here; the page decides where they stand.
 */

type Scene = 'ready' | 'empty' | 'loading' | 'failed' | 'offline';

interface Args {
  readonly scene: Scene;
}

const TC = { slug: 'team-console', name: 'Team console' };

const question = (
  number: number,
  title: string,
  section: QuestionItem['section'] = 'question',
): QuestionItem => ({
  project: TC,
  section,
  number,
  key: `TC-${String(number)}`,
  title,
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

const QUESTIONS: QuestionItem[] = [
  question(412, 'Оставить ли экспорт в CSV в первом релизе?'),
  question(417, 'Экран настроек: вариант с одной колонкой', 'design'),
  question(420, 'Релиз 0.17: go / no-go', 'release'),
  question(421, 'Какой домен брать для демо?'),
];

const run = (): OrchestrationRunDto =>
  orchestrationRunFixture({
    orchestration: runningOrchestrationFixture({
      liveStepId: null,
      children: { queued: 1, running: 2, finished: 3, failed: 0 },
    }),
    steps: [
      runStepFixture({
        n: 2,
        children: [
          {
            job: runJobFixture({ id: 'j1', kind: 'task', role: 'dev', state: 'running', items: [412] }),
            prNumber: 455,
          },
          {
            job: runJobFixture({ id: 'j2', kind: 'task', role: 'dev-heavy', state: 'running', items: [418] }),
            prNumber: null,
          },
          {
            job: runJobFixture({ id: 'j3', kind: 'task', role: 'dev-light', state: 'queued', items: [419] }),
            prNumber: null,
          },
        ],
      }),
    ],
  });

const idle = (): OrchestrationRunDto =>
  orchestrationRunFixture({
    orchestration: { ...runningOrchestrationFixture(), state: 'idle', liveStepId: null },
    steps: [],
  });

const never = new Promise<never>(() => undefined);

function withScene(scene: Scene) {
  return applicationConfig({
    providers: [
      provideRouter([]),
      {
        provide: QuestionsApi,
        useValue: {
          projectQuestions: async () => {
            switch (scene) {
              case 'loading':
                return never;
              case 'failed':
                throw new Error('503');
              case 'empty':
                return [];
              default:
                return QUESTIONS;
            }
          },
        },
      },
      {
        provide: OrchestrationApi,
        useValue: {
          getRun: async () => {
            switch (scene) {
              case 'loading':
                return never;
              case 'failed':
                return { ok: false, failure: { kind: 'error', slug: null } };
              case 'empty':
                return { ok: true, value: idle() };
              default:
                return { ok: true, value: run() };
            }
          },
        },
      },
      { provide: NetworkStatus, useValue: { online: signal(scene !== 'offline') } },
    ],
  });
}

const meta: Meta<Args> = {
  title: 'Widgets/Chat rails',
  decorators: [moduleMetadata({ imports: [ChatRailWaits, ChatRailWork] })],
  render: () => ({
    template: `
      <div style="display: grid; grid-template-columns: var(--pane-w) var(--pane-w); gap: var(--space-8)">
        <tc-chat-rail-waits [project]="{ slug: 'team-console', name: 'Team console' }" />
        <tc-chat-rail-work slug="team-console" />
      </div>
    `,
  }),
  args: { scene: 'ready' },
};

export default meta;
type Story = StoryObj<Args>;

/** Three questions and «Все вопросы: 4»; the run's sentence, its live tasks and «Открыть доску». */
export const Ready: Story = { decorators: [withScene('ready')] };
/** Nothing waits and nothing is in progress: one line each, the board still a step away. */
export const Empty: Story = { decorators: [withScene('empty')] };
/** The reads are on their way. */
export const Loading: Story = { decorators: [withScene('loading')] };
/** Both reads failed: each rail says so and offers Retry; the conversation beside them is untouched. */
export const Failed: Story = { decorators: [withScene('failed')] };
/** The network is gone: the rails keep what they have and say so. */
export const Offline: Story = { decorators: [withScene('offline')] };
