import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { JobsApi } from '@console/entities/job';
import {
  idleOrchestrationFixture,
  OrchestrationApi,
  orchestrationRunFixture,
  runHistoryFixture,
  runJobFixture,
  runningOrchestrationFixture,
  runStepFixture,
  type OrchestrationResult,
} from '@console/entities/orchestration';
import { TeamStatusStore } from '@console/entities/team-run';
import type {
  JobDto,
  OrchestrationRunDto,
  OrchestrationRunStepDto,
  RunnerAvailability,
  TeamState,
} from '@shared/contracts';
import { applicationConfig, moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { RunView } from './run-view';

// The run view's states (UX spec #1036 §5, S0–S15) over fake APIs: no request leaves Storybook. Times are relative to
// when the story opens, so elapsed times and the stalled rule read as they would live.

type Answer = OrchestrationResult<OrchestrationRunDto>;

const MIN = 60_000;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
const id = (n: number): string => `01M6YSNJ0000000000000C${String(n).padStart(4, '0')}`;

interface Fakes {
  readonly read: Answer | 'pending';
  readonly canRunNow?: boolean;
  readonly availability?: RunnerAvailability;
  readonly teamState?: TeamState;
  /** Later reads fail: the stale banner over the first story (S10). */
  readonly thenFail?: boolean;
}

function withFakes(fakes: Fakes) {
  let reads = 0;
  const run = fakes.read === 'pending' ? null : fakes.read.ok ? fakes.read.value : null;
  const jobs: JobDto[] = (run?.steps ?? []).flatMap((step) => [
    step.job,
    ...step.children.map((child) => child.job),
  ]);
  return applicationConfig({
    providers: [
      provideRouter([]),
      {
        provide: OrchestrationApi,
        useValue: {
          getRun: async () => {
            reads += 1;
            if (fakes.read === 'pending') {
              return new Promise(() => undefined);
            }
            return reads > 1 && fakes.thenFail === true
              ? { ok: false, failure: { kind: 'offline', slug: null } }
              : fakes.read;
          },
          get: async () => ({ ok: true, value: run?.orchestration ?? idleOrchestrationFixture() }),
          getRuns: async () => ({ ok: true, value: { runs: runHistoryFixture() } }),
          start: async () => ({ ok: true, value: runningOrchestrationFixture() }),
          stop: async () => ({ ok: true, value: idleOrchestrationFixture() }),
        },
      },
      {
        provide: JobsApi,
        useValue: {
          list: async () => ({
            ok: true,
            value: {
              jobs: jobs.filter(
                (job) => job.state === 'running' || job.state === 'claimed' || job.state === 'queued',
              ),
              nextCursor: null,
              runnerAvailability: fakes.availability ?? 'ready',
              canRunNow: fakes.canRunNow ?? true,
            },
          }),
          events: async (_slug: string, jobId: string) => ({
            ok: true,
            value: {
              events:
                jobId === id(1)
                  ? [
                      {
                        seq: 1,
                        at: ago(2 * MIN),
                        level: 'info',
                        kind: 'notice',
                        payload: { message: 'Пишу тесты для валидатора…' },
                      },
                      {
                        seq: 2,
                        at: ago(MIN),
                        level: 'info',
                        kind: 'log',
                        payload: { message: 'pnpm test: 41 passed' },
                      },
                    ]
                  : [],
              nextCursor: null,
            },
          }),
        },
      },
      {
        provide: TeamStatusStore,
        useValue: { slug: signal('team-console'), status: signal({ state: fakes.teamState ?? 'running' }) },
      },
    ],
  });
}

const ok = (value: OrchestrationRunDto): Answer => ({ ok: true, value });

/** Step 3 of a run: two developers at work (one with a PR and a log), one waiting for a runner; steps 2 and 1 done. */
function workingSteps(): OrchestrationRunStepDto[] {
  return [
    runStepFixture({
      n: 3,
      job: runJobFixture({ id: id(30), createdAt: ago(20 * MIN) }),
      children: [
        {
          job: runJobFixture({
            id: id(1),
            kind: 'task',
            role: 'dev',
            state: 'running',
            items: [412],
            startedAt: ago(18 * MIN),
            leaseUntil: ago(-4 * MIN),
            result: null,
          }),
          prNumber: 455,
        },
        {
          job: runJobFixture({
            id: id(2),
            kind: 'task',
            role: 'dev-light',
            state: 'running',
            items: [418],
            startedAt: ago(6 * MIN),
            leaseUntil: ago(-4 * MIN),
            result: null,
          }),
          prNumber: null,
        },
        {
          job: runJobFixture({
            id: id(3),
            kind: 'task',
            role: 'dev',
            state: 'queued',
            items: [420],
            result: null,
          }),
          prNumber: null,
        },
      ],
    }),
    runStepFixture({ n: 2, job: runJobFixture({ id: id(20), createdAt: ago(40 * MIN) }) }),
    runStepFixture({ n: 1, job: runJobFixture({ id: id(10), createdAt: ago(72 * MIN) }) }),
  ];
}

const working = (): OrchestrationRunDto =>
  orchestrationRunFixture({
    orchestration: runningOrchestrationFixture({
      steps: 3,
      liveStepId: null,
      children: { queued: 1, running: 2, finished: 3, failed: 0 },
    }),
    startedAt: ago(72 * MIN),
    updatedAt: ago(MIN),
    steps: workingSteps(),
  });

const meta: Meta = {
  title: 'Widgets/Run view',
  decorators: [moduleMetadata({ imports: [RunView] })],
  render: () => ({
    template: `
      <div style="max-width: calc(var(--card-min-w) * 2)">
        <tc-run-view slug="team-console" projectName="team-console" repo="geeera/team-console" />
      </div>
    `,
  }),
};

export default meta;
type Story = StoryObj;

/** S0: no run ever. */
export const NeverRan: Story = {
  decorators: [
    withFakes({
      read: ok(
        orchestrationRunFixture({
          orchestration: idleOrchestrationFixture(),
          steps: [],
          startedAt: null,
          updatedAt: null,
        }),
      ),
    }),
  ],
};

/** S1: the first step is queued and the runner is offline. */
export const StartingRunnerOffline: Story = {
  decorators: [
    withFakes({ read: ok(orchestrationRunFixture({ startedAt: ago(MIN) })), availability: 'offline' }),
  ],
};

/** S2: a step runs. */
export const StepRunning: Story = {
  decorators: [
    withFakes({
      read: ok(
        orchestrationRunFixture({
          orchestration: runningOrchestrationFixture({ steps: 2, liveStepId: id(20) }),
          startedAt: ago(30 * MIN),
          steps: [
            runStepFixture({
              n: 2,
              job: runJobFixture({ id: id(20), state: 'running', result: null, leaseUntil: ago(-4 * MIN) }),
              next: null,
            }),
            runStepFixture({ n: 1, job: runJobFixture({ id: id(10) }) }),
          ],
        }),
      ),
    }),
  ],
};

/** S3: developers work; the running one shows its events and PR. */
export const ChildrenRunning: Story = { decorators: [withFakes({ read: ok(working()) })] };

/** S4: the team waits for the owner's answer. */
export const WaitingForOwner: Story = {
  decorators: [
    withFakes({
      read: ok({
        ...working(),
        orchestration: runningOrchestrationFixture({
          steps: 3,
          state: 'waiting-owner',
          waitReason: 'owner',
          liveStepId: null,
        }),
      }),
    }),
  ],
};

/** S4: a step was lost twice. */
export const StepLostTwice: Story = {
  decorators: [
    withFakes({
      read: ok({
        ...working(),
        orchestration: runningOrchestrationFixture({
          steps: 3,
          state: 'waiting-owner',
          waitReason: 'step-lost',
          liveStepId: null,
        }),
      }),
    }),
  ],
};

/** S5: the failure streak paused development. */
export const PausedByFailures: Story = {
  decorators: [withFakes({ read: ok(working()), teamState: 'paused-by-team' })],
};

/** S7: the owner stopped the run; its cancelled tasks stay listed. */
export const StoppedByOwner: Story = {
  decorators: [
    withFakes({
      read: ok(
        orchestrationRunFixture({
          orchestration: idleOrchestrationFixture(),
          startedAt: ago(90 * MIN),
          steps: [
            runStepFixture({
              n: 2,
              job: runJobFixture({
                id: id(20),
                state: 'cancelled',
                result: { reason: 'orchestration-stopped' },
              }),
              next: null,
              children: [
                {
                  job: runJobFixture({
                    id: id(4),
                    kind: 'task',
                    role: 'dev',
                    state: 'cancelled',
                    items: [431],
                    result: null,
                  }),
                  prNumber: null,
                },
              ],
            }),
            runStepFixture({ n: 1, job: runJobFixture({ id: id(10) }) }),
          ],
          lastRun: {
            runId: id(99),
            reason: 'stopped',
            endedAt: ago(5 * MIN),
            steps: 2,
            children: { finished: 2, failed: 0, cancelled: 1 },
          },
        }),
      ),
    }),
  ],
};

/** S8: the run is done. */
export const Done: Story = {
  decorators: [
    withFakes({
      read: ok(
        orchestrationRunFixture({
          orchestration: idleOrchestrationFixture(),
          steps: [
            runStepFixture({
              n: 4,
              next: 'done',
              job: runJobFixture({ result: { summary: 'Очередь пуста.', metrics: { next: 'done' } } }),
            }),
          ],
          lastRun: {
            runId: id(99),
            reason: 'done',
            endedAt: ago(MIN),
            steps: 4,
            children: { finished: 6, failed: 1, cancelled: 0 },
          },
        }),
      ),
    }),
  ],
};

/** S9: the step cap stopped the run: said plainly, with «Запустить команду снова». */
export const StepCapReached: Story = {
  decorators: [
    withFakes({
      read: ok(
        orchestrationRunFixture({
          orchestration: idleOrchestrationFixture(),
          steps: [],
          lastRun: {
            runId: id(99),
            reason: 'cap',
            endedAt: ago(MIN),
            steps: 20,
            children: { finished: 9, failed: 2, cancelled: 0 },
          },
        }),
      ),
    }),
  ],
};

/** S10: a refresh failed; the story stays with its time. Wait one poll (10 s) for the banner. */
export const StaleAfterFailedRefresh: Story = {
  decorators: [withFakes({ read: ok(working()), thenFail: true })],
};

/** S12: nothing runs and no step is queued for over ten minutes. */
export const Stalled: Story = {
  decorators: [
    withFakes({
      read: ok({
        ...working(),
        orchestration: runningOrchestrationFixture({ steps: 3, liveStepId: null }),
        steps: workingSteps().map((step) => ({ ...step, children: [] })),
        updatedAt: ago(14 * MIN),
      }),
    }),
  ],
};

/** S13: a graceful stop lets the current task finish. */
export const Stopping: Story = {
  decorators: [
    withFakes({
      read: ok({
        ...working(),
        orchestration: runningOrchestrationFixture({ steps: 3, state: 'stopping', liveStepId: null }),
      }),
    }),
  ],
};

/** S14: a member follows the run without controls. */
export const Member: Story = { decorators: [withFakes({ read: ok(working()), canRunNow: false })] };

/** S15: the first read is on its way. */
export const Loading: Story = { decorators: [withFakes({ read: 'pending' })] };

/** S15: the first read failed. */
export const LoadFailed: Story = {
  decorators: [withFakes({ read: { ok: false, failure: { kind: 'error', slug: null } } })],
};
