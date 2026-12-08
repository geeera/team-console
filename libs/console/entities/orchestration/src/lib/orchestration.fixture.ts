import type {
  JobDto,
  OrchestrationDto,
  OrchestrationRunDto,
  OrchestrationRunStepDto,
} from '@shared/contracts';

/** Ids that pass `isUlid`, for specs and stories. */
export const ORCHESTRATION_FIXTURE_IDS = {
  run: '01M6YSNJ00000000000000R001',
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
