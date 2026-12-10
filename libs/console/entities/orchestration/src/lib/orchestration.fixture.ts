import type {
  JobDto,
  JobWatchDto,
  OrchestrationDto,
  OrchestrationPastRunDto,
  OrchestrationRunDto,
  OrchestrationRunStepDto,
  OrchestrationRunSummaryDto,
} from '@shared/contracts';

/** Ids that pass `isUlid`, for specs and stories. */
export const ORCHESTRATION_FIXTURE_IDS = {
  run: '01M6YSNJ00000000000000R001',
  olderRun: '01M6YSNJ00000000000000R000',
  step: '01M6YSNJ00000000000000S001',
} as const;

/** No run: what Stop answers and what a project that never started one reads. */
export function idleOrchestrationFixture(): OrchestrationDto {
  return {
    runId: null,
    steps: 0,
    state: 'idle',
    liveStepId: null,
    children: { queued: 0, running: 0, finished: 0, failed: 0 },
    waitReason: null,
  };
}

/** A run on its first step, as Start answers it; `overrides` for the other states. */
export function runningOrchestrationFixture(overrides: Partial<OrchestrationDto> = {}): OrchestrationDto {
  return {
    runId: ORCHESTRATION_FIXTURE_IDS.run,
    steps: 1,
    state: 'running',
    liveStepId: ORCHESTRATION_FIXTURE_IDS.step,
    children: { queued: 0, running: 0, finished: 0, failed: 0 },
    waitReason: null,
    ...overrides,
  };
}

const FIXTURE_AT = '2026-12-02T14:02:00.000Z';

/** A job as the run view lists it; `overrides` for its kind, state and times. */
export function runJobFixture(overrides: Partial<JobDto> = {}): JobDto {
  return {
    id: ORCHESTRATION_FIXTURE_IDS.step,
    projectSlug: 'team-console',
    kind: 'orchestrate',
    role: 'orchestrator',
    state: 'finished',
    items: [],
    priority: 1,
    requestedBy: 'system:orchestration',
    needsLocal: false,
    dispatch: 'pull',
    runnerId: null,
    attempt: 1,
    maxMinutes: 30,
    createdAt: FIXTURE_AT,
    claimedAt: FIXTURE_AT,
    leaseUntil: null,
    startedAt: FIXTURE_AT,
    finishedAt: FIXTURE_AT,
    result: { summary: 'Передал задачи разработчикам.', metrics: { next: 'children' } },
    ...overrides,
  };
}

/** A held job's watch report (#1320): 186k of 300k, one session; `overrides` for each S16/S17 state. */
export function jobWatchFixture(overrides: Partial<JobWatchDto> = {}): JobWatchDto {
  return {
    v: 1,
    state: 'ok',
    contextTokens: 186_000,
    contextLimit: 300_000,
    sessions: 1,
    restarts: 0,
    nudges: 0,
    compactions: 0,
    silentForSeconds: null,
    at: FIXTURE_AT,
    ...overrides,
  };
}

/** A step of the run view, newest-first lists take several; `children` default to none. */
export function runStepFixture(overrides: Partial<OrchestrationRunStepDto> = {}): OrchestrationRunStepDto {
  return { n: 1, job: runJobFixture(), next: 'children', children: [], moreChildren: false, ...overrides };
}

/** The run view's answer: by default a run on its first step, queued; `overrides` for every other state. */
export function orchestrationRunFixture(overrides: Partial<OrchestrationRunDto> = {}): OrchestrationRunDto {
  return {
    orchestration: runningOrchestrationFixture(),
    startedAt: FIXTURE_AT,
    updatedAt: FIXTURE_AT,
    steps: [
      runStepFixture({
        job: runJobFixture({
          state: 'queued',
          claimedAt: null,
          startedAt: null,
          finishedAt: null,
          result: null,
        }),
        next: null,
      }),
    ],
    lastRun: null,
    ...overrides,
  };
}

/** An older run as `?run=` opens it (#1242): two steps, ended, its ending no longer recorded. */
export function pastRunFixture(overrides: Partial<OrchestrationPastRunDto> = {}): OrchestrationPastRunDto {
  return {
    runId: ORCHESTRATION_FIXTURE_IDS.olderRun,
    isLatest: false,
    startedAt: '2026-11-28T09:00:00.000Z',
    updatedAt: '2026-11-28T11:40:00.000Z',
    steps: [
      runStepFixture({
        n: 2,
        job: runJobFixture({
          id: '01M6YSNJ00000000000000S003',
          result: { summary: 'Готово.', metrics: { next: 'done' } },
        }),
        next: 'done',
      }),
      runStepFixture({ job: runJobFixture({ id: '01M6YSNJ00000000000000S002' }) }),
    ],
    children: { finished: 3, failed: 1, cancelled: 0 },
    ending: null,
    ...overrides,
  };
}

/** «Прошлые прогоны» (#1242): the latest run, then two older ones. */
export function runHistoryFixture(): readonly OrchestrationRunSummaryDto[] {
  return [
    { runId: ORCHESTRATION_FIXTURE_IDS.run, startedAt: FIXTURE_AT, steps: 1, isLatest: true },
    {
      runId: ORCHESTRATION_FIXTURE_IDS.olderRun,
      startedAt: '2026-11-28T09:00:00.000Z',
      steps: 2,
      isLatest: false,
    },
    {
      runId: '01M6YSNJ00000000000000Q999',
      startedAt: '2026-11-20T09:00:00.000Z',
      steps: 20,
      isLatest: false,
    },
  ];
}
