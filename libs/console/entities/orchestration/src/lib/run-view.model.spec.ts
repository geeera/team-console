import type { OrchestrationRunDto } from '@shared/contracts';
import {
  idleOrchestrationFixture,
  ORCHESTRATION_FIXTURE_IDS,
  orchestrationRunFixture,
  runJobFixture,
  runningOrchestrationFixture,
  runStepFixture,
} from './orchestration.fixture';
import {
  elapsedMsOf,
  isLeaseLapsed,
  jobOutcomeTextOf,
  nowLineOf,
  pauseReasonKeyOf,
  RUN_STALLED_AFTER_MS,
  runPhaseOf,
  startingOfflineKeyOf,
  stepNextKeyOf,
  type RunPhase,
} from './run-view.model';

const NOW = Date.parse('2026-12-02T15:00:00.000Z');
const at = (msAgo: number): string => new Date(NOW - msAgo).toISOString();
const LAST = {
  runId: ORCHESTRATION_FIXTURE_IDS.run,
  reason: 'done' as const,
  endedAt: at(0),
  steps: 3,
  children: { finished: 3, failed: 0, cancelled: 0 },
};

const settled = (movedMsAgo: number): OrchestrationRunDto =>
  orchestrationRunFixture({
    orchestration: runningOrchestrationFixture({ liveStepId: null }),
    steps: [runStepFixture()],
    updatedAt: at(movedMsAgo),
  });

describe('runPhaseOf', () => {
  it.each<[string, OrchestrationRunDto, RunPhase]>([
    [
      'S0 never',
      orchestrationRunFixture({ orchestration: idleOrchestrationFixture(), steps: [], lastRun: null }),
      'never',
    ],
    [
      'S7–S9 ended',
      orchestrationRunFixture({ orchestration: idleOrchestrationFixture(), lastRun: LAST }),
      'ended',
    ],
    ['S1 starting', orchestrationRunFixture(), 'starting'],
    [
      'S2 a later queued step',
      orchestrationRunFixture({
        steps: [runStepFixture({ n: 2, job: runJobFixture({ state: 'queued' }), next: null })],
      }),
      'step',
    ],
    [
      'S2 a running step',
      orchestrationRunFixture({
        steps: [runStepFixture({ job: runJobFixture({ state: 'running' }), next: null })],
      }),
      'step',
    ],
    [
      'S3 children by count',
      orchestrationRunFixture({
        orchestration: runningOrchestrationFixture({
          liveStepId: null,
          children: { queued: 1, running: 1, finished: 0, failed: 0 },
        }),
      }),
      'children',
    ],
    [
      'S3 a live review child',
      orchestrationRunFixture({
        orchestration: runningOrchestrationFixture({ liveStepId: null }),
        steps: [
          runStepFixture({
            children: [{ job: runJobFixture({ kind: 'review', state: 'running' }), prNumber: 12 }],
          }),
        ],
      }),
      'children',
    ],
    ['S3b between', settled(60_000), 'between'],
    ['S12 stalled', settled(RUN_STALLED_AFTER_MS + 1), 'stalled'],
    [
      'S4 waiting',
      orchestrationRunFixture({
        orchestration: runningOrchestrationFixture({
          state: 'waiting-owner',
          waitReason: 'owner',
          liveStepId: null,
        }),
      }),
      'waiting',
    ],
    [
      'S13 stopping',
      orchestrationRunFixture({ orchestration: runningOrchestrationFixture({ state: 'stopping' }) }),
      'stopping',
    ],
  ])('%s', (_name, run, phase) => {
    expect(runPhaseOf(run, NOW)).toBe(phase);
  });

  it('is never stalled without a known last move', () => {
    expect(runPhaseOf({ ...settled(0), updatedAt: null }, NOW)).toBe('between');
  });
});

describe('nowLineOf', () => {
  it('words each phase, the step and child counts as params, and leaves ended and stalled to their blocks', () => {
    const run = orchestrationRunFixture({
      orchestration: runningOrchestrationFixture({
        steps: 3,
        children: { queued: 1, running: 2, finished: 3, failed: 0 },
      }),
    });
    expect(nowLineOf(run, 'step', 20)).toEqual({ key: 'run.state.step', params: { n: '3', max: '20' } });
    expect(nowLineOf(run, 'children', 20)).toEqual({
      key: 'run.state.children',
      params: { running: '2', queued: '1', finished: '3' },
    });
    expect(nowLineOf(run, 'never', 20)?.key).toBe('orchestration.state.idle');
    expect(nowLineOf(run, 'stopping', 20)?.key).toBe('orchestration.state.stopping');
    expect(nowLineOf(run, 'ended', 20)).toBeNull();
    expect(nowLineOf(run, 'stalled', 20)).toBeNull();
  });
});

describe('the small readings', () => {
  it('says the first step waits for an away runner only while starting', () => {
    expect(startingOfflineKeyOf('starting', 'offline')).toBe('run.state.startingOffline');
    expect(startingOfflineKeyOf('starting', 'team-paused')).toBe('run.state.startingOffline');
    expect(startingOfflineKeyOf('starting', 'ready')).toBeNull();
    expect(startingOfflineKeyOf('step', 'offline')).toBeNull();
    expect(startingOfflineKeyOf('starting', null)).toBeNull();
  });

  it('words each pause and none while the team runs', () => {
    expect(pauseReasonKeyOf('paused-by-team')).toBe('run.pauseReason.failures');
    expect(pauseReasonKeyOf('paused-by-budget')).toBe('run.pauseReason.budget');
    expect(pauseReasonKeyOf('paused-by-owner')).toBe('run.pauseReason.owner');
    expect(pauseReasonKeyOf('running')).toBeNull();
    expect(pauseReasonKeyOf(null)).toBeNull();
  });

  it('flags a held job whose lease lapsed, and only a held one', () => {
    expect(isLeaseLapsed({ state: 'running', leaseUntil: at(1000) }, NOW)).toBe(true);
    expect(isLeaseLapsed({ state: 'running', leaseUntil: at(-1000) }, NOW)).toBe(false);
    expect(isLeaseLapsed({ state: 'finished', leaseUntil: at(1000) }, NOW)).toBe(false);
    expect(isLeaseLapsed({ state: 'claimed', leaseUntil: null }, NOW)).toBe(false);
  });

  it('measures a held job from its start, else its claim', () => {
    expect(
      elapsedMsOf({ state: 'running', startedAt: at(18 * 60_000), claimedAt: at(20 * 60_000) }, NOW),
    ).toBe(18 * 60_000);
    expect(elapsedMsOf({ state: 'claimed', startedAt: null, claimedAt: at(60_000) }, NOW)).toBe(60_000);
    expect(elapsedMsOf({ state: 'queued', startedAt: null, claimedAt: null }, NOW)).toBeNull();
  });

  it('reads a summary as text only, and a step outcome only once it finished', () => {
    expect(jobOutcomeTextOf({ result: { summary: '<b>x</b>' } })).toBe('<b>x</b>');
    expect(jobOutcomeTextOf({ result: { summary: '  ' } })).toBeNull();
    expect(jobOutcomeTextOf({ result: null })).toBeNull();
    expect(stepNextKeyOf(runStepFixture())).toBe('run.step.next.children');
    expect(stepNextKeyOf(runStepFixture({ next: null }))).toBe('run.step.next.none');
    expect(stepNextKeyOf(runStepFixture({ next: 'blocked' }))).toBe('run.step.next.blocked');
    expect(stepNextKeyOf(runStepFixture({ job: runJobFixture({ state: 'running' }) }))).toBeNull();
  });
});
