import { ORCHESTRATE_MAX_STEPS, type JobState, type OrchestrationWaitReason } from '@shared/contracts';
import {
  releases,
  stallEscalationOf,
  stepNextOf,
  stepOutcomeOf,
  waitReasonOf,
  wakeDecisionOf,
  type StepOutcome,
  type WakeCause,
  type WakeDecision,
  type WakeInput,
} from './orchestration-wake';

// #1039, #1035 (ADR 0010 decision 1 and its amendment): the wake is a pure decision over the run's rows; the routes
// and the sweep apply it (orchestration.spec.ts and orchestration-recovery.spec.ts prove those paths end to end).

const RUN = '01M6YSNJ00000000000000RR01';
const CAUSES: readonly WakeCause[] = [
  'finish',
  'answer',
  'resume',
  'account-resume',
  'continue',
  'cancel',
  'sweep',
  'stop',
];
const BASE: WakeInput = {
  runId: RUN,
  steps: 1,
  liveStep: false,
  liveChildren: 0,
  paused: false,
  stopping: false,
  tail: ['children'],
  cause: 'finish',
  answeredSinceStep: false,
};
const finished = (next: unknown): { state: JobState; result: Record<string, unknown> } => ({
  state: 'finished',
  result: { summary: 'step', metrics: { exitCode: 0, next }, acted: false },
});

describe('stepOutcomeOf', () => {
  it.each<[string, Parameters<typeof stepOutcomeOf>[0], StepOutcome]>([
    ['no step yet', null, 'none'],
    ['a queued step', { state: 'queued', result: null }, 'live'],
    ['a claimed step', { state: 'claimed', result: null }, 'live'],
    ['a running step', { state: 'running', result: null }, 'live'],
    ['next: children', finished('children'), 'children'],
    ['next: review', finished('review'), 'review'],
    ['next: owner', finished('owner'), 'owner'],
    ['next: done', finished('done'), 'done'],
    ['next: blocked', finished('blocked'), 'blocked'],
    ['a finish without next', { state: 'finished', result: { metrics: { exitCode: 0 } } }, 'next-missing'],
    ['a finish with an unknown next', finished('merge-everything'), 'next-missing'],
    ['a finish with a next that is no string', finished(7), 'next-missing'],
    [
      'a finish whose metrics are no object',
      { state: 'finished', result: { metrics: 'done' } },
      'next-missing',
    ],
    ['a finish with no result', { state: 'finished', result: null }, 'next-missing'],
    ['a failed step', { state: 'failed', result: { reason: 'exit' } }, 'failed'],
    [
      'a step refused by a release that runs none (#1734)',
      { state: 'failed', result: { metrics: { reason: 'kind-not-run' } } },
      'kind-not-run',
    ],
    [
      'a step refused for another reason',
      { state: 'failed', result: { metrics: { reason: 'x' } } },
      'failed',
    ],
    ['a lost step', { state: 'lost', result: { reason: 'lost' } }, 'lost'],
    [
      'a step the owner cancelled',
      { state: 'cancelled', result: { reason: 'owner-cancelled' } },
      'cancelled',
    ],
    [
      'a step cancelled with its parent',
      { state: 'cancelled', result: { reason: 'parent-cancelled' } },
      'failed',
    ],
    [
      'a step "Stop everything" ended (#1559)',
      { state: 'cancelled', result: { reason: 'account-stopped' } },
      'account-stopped',
    ],
    ['a cancelled step without a reason', { state: 'cancelled', result: null }, 'failed'],
  ])('%s → %s', (_, step, outcome) => {
    expect(stepOutcomeOf(step)).toBe(outcome);
  });
});

describe('stepNextOf', () => {
  it('reads metrics.next as one of the five values, anything else as null', () => {
    expect(stepNextOf(finished('review').result)).toBe('review');
    expect(stepNextOf(finished(null).result)).toBeNull();
    expect(stepNextOf({ metrics: 'done' })).toBeNull();
    expect(stepNextOf(null)).toBeNull();
  });
});

describe('stallEscalationOf (#1320 S2)', () => {
  const withMetrics = (metrics: unknown): Record<string, unknown> => ({ summary: 'step', metrics });

  it.each<[string, Record<string, unknown> | null, { nudges: number } | null]>([
    ['an escalation after two nudges', withMetrics({ stall: 'escalated', nudges: 2 }), { nudges: 2 }],
    ['an escalation with maxNudges 0', withMetrics({ stall: 'escalated', nudges: 0 }), { nudges: 0 }],
    ['an escalation without a count', withMetrics({ stall: 'escalated' }), { nudges: 0 }],
    ['an escalation with a malformed count', withMetrics({ stall: 'escalated', nudges: -1 }), { nudges: 0 }],
    ['a fractional count', withMetrics({ stall: 'escalated', nudges: 1.5 }), { nudges: 0 }],
    ['a nudge that then reported', withMetrics({ stall: 'nudged', nudges: 1, next: 'review' }), null],
    ['no stall at all', withMetrics({ exitCode: 0 }), null],
    ['metrics that are no object', withMetrics('escalated'), null],
    ['no result', null, null],
  ])('%s → %j', (_label, result, expected) => {
    expect(stallEscalationOf(result)).toEqual(expected);
  });
});

describe('waitReasonOf (newest step first)', () => {
  it.each<[readonly StepOutcome[], OrchestrationWaitReason | null]>([
    [[], null],
    [['none'], null],
    [['children'], null],
    [['review', 'owner'], null],
    [['owner'], 'owner'],
    [['owner', 'lost'], 'owner'],
    [['next-missing'], 'next-missing'],
    [['cancelled'], 'step-cancelled'],
    [['blocked'], 'item-not-workable'],
    [['blocked', 'lost'], 'item-not-workable'],
    [['children', 'blocked'], null],
    [['failed'], null],
    [['kind-not-run'], 'kind-not-run'],
    [['children', 'kind-not-run'], null],
    [['failed', 'failed'], null],
    // A lost step is retried once: one loss is due, two in a row wait.
    [['lost'], null],
    [['lost', 'children'], null],
    [['lost', 'failed'], null],
    [['lost', 'lost'], 'step-lost'],
    [['children', 'lost'], null],
    // #1559: a stop of the account is no failure and no wait, and breaks a row of lost steps.
    [['account-stopped'], null],
    [['account-stopped', 'owner'], null],
    [['lost', 'account-stopped'], null],
  ])('%o → %s', (tail, reason) => {
    expect(waitReasonOf(tail)).toBe(reason);
  });
});

describe('releases', () => {
  const REASONS: readonly OrchestrationWaitReason[] = [
    'owner',
    'next-missing',
    'step-lost',
    'step-cancelled',
    'item-not-workable',
    'kind-not-run',
  ];
  const expected = (cause: WakeCause, reason: OrchestrationWaitReason): boolean =>
    cause === 'continue' || (cause === 'answer' && (reason === 'owner' || reason === 'item-not-workable'));

  it.each(CAUSES.flatMap((cause) => REASONS.map((reason) => [cause, reason] as const)))(
    '%s releases %s only when the owner acted on that reason',
    (cause, reason) => {
      expect(releases(cause, reason)).toBe(expected(cause, reason));
    },
  );
});

describe('wakeDecisionOf', () => {
  it.each<[string, Partial<WakeInput>, WakeDecision]>([
    ['an idle project (no run)', { runId: null }, 'end-run'],
    ['a live step', { liveStep: true }, 'wait-children'],
    ['live children', { liveChildren: 2 }, 'wait-children'],
    ['a live step while paused', { liveStep: true, paused: true }, 'wait-children'],
    ['live children at the cap', { liveChildren: 1, steps: ORCHESTRATE_MAX_STEPS }, 'wait-children'],
    [
      'live children while the run waits for the owner',
      { liveChildren: 1, tail: ['owner'] },
      'wait-children',
    ],
    ['a pause with nothing live', { paused: true }, 'paused'],
    // #1035 graceful stop: live jobs finish, then the run ends — before a pause, a wait or the cap is judged.
    ['a graceful stop with a live step', { stopping: true, liveStep: true }, 'wait-children'],
    ['a graceful stop with nothing live', { stopping: true }, 'end-run'],
    ['a graceful stop while paused', { stopping: true, paused: true }, 'end-run'],
    ['a graceful stop of a run waiting for the owner', { stopping: true, tail: ['owner'] }, 'end-run'],
    ['a graceful stop woken by Continue', { stopping: true, cause: 'continue' }, 'end-run'],
    ['a pause after next: done', { paused: true, tail: ['done'] }, 'paused'],
    ['a pause woken by Continue', { paused: true, cause: 'continue', tail: ['owner'] }, 'paused'],
    ['next: children', {}, 'enqueue-step'],
    ['next: review', { tail: ['review'] }, 'enqueue-step'],
    ['next: owner', { tail: ['owner'] }, 'wait-owner'],
    ['next: done', { tail: ['done'] }, 'end-run'],
    ['next: blocked (#1126)', { tail: ['blocked'] }, 'wait-owner'],
    ['next: blocked woken by an answer', { tail: ['blocked'], cause: 'answer' }, 'enqueue-step'],
    ['next: blocked at the cap', { tail: ['blocked'], steps: ORCHESTRATE_MAX_STEPS }, 'cap'],
    ['next: done at the cap', { tail: ['done'], steps: ORCHESTRATE_MAX_STEPS }, 'end-run'],
    ['a finish without next (was a re-step before #1035)', { tail: ['next-missing'] }, 'wait-owner'],
    ['a failed step goes on', { tail: ['failed'] }, 'enqueue-step'],
    ['a step the runner does not run (#1734)', { tail: ['kind-not-run'], cause: 'sweep' }, 'wait-owner'],
    ['the same woken by Continue', { tail: ['kind-not-run'], cause: 'continue' }, 'enqueue-step'],
    ['a first lost step is retried', { tail: ['lost', 'children'], cause: 'sweep' }, 'enqueue-step'],
    ['a second lost step in a row waits', { tail: ['lost', 'lost'], cause: 'sweep' }, 'wait-owner'],
    ['a step the owner cancelled waits', { tail: ['cancelled'], cause: 'cancel' }, 'wait-owner'],
    ['a step the account stop ended', { tail: ['account-stopped'], cause: 'account-resume' }, 'enqueue-step'],
    ['the same, had the resume’s wake failed', { tail: ['account-stopped'], cause: 'sweep' }, 'enqueue-step'],
    [
      'the same on a paused team',
      { tail: ['account-stopped'], cause: 'account-resume', paused: true },
      'paused',
    ],
    ['a resume of a run waiting for the owner', { tail: ['owner'], cause: 'resume' }, 'wait-owner'],
    ['an account resume of such a run', { tail: ['owner'], cause: 'account-resume' }, 'wait-owner'],
    [
      'a resume after the owner answered meanwhile',
      { tail: ['owner'], cause: 'resume', answeredSinceStep: true },
      'enqueue-step',
    ],
    [
      'an account resume after the owner answered meanwhile',
      { tail: ['blocked'], cause: 'account-resume', answeredSinceStep: true },
      'enqueue-step',
    ],
    [
      'an answer meanwhile to a step that broke',
      { tail: ['next-missing'], cause: 'resume', answeredSinceStep: true },
      'wait-owner',
    ],
    ['no step result yet', { tail: [] }, 'enqueue-step'],
    ['one step under the cap', { steps: ORCHESTRATE_MAX_STEPS - 1 }, 'enqueue-step'],
    ['the cap (20 steps, owner decision 2026-11-26)', { steps: ORCHESTRATE_MAX_STEPS }, 'cap'],
    ['past the cap', { steps: ORCHESTRATE_MAX_STEPS + 3 }, 'cap'],
    ['next: owner at the cap', { tail: ['owner'], steps: ORCHESTRATE_MAX_STEPS }, 'cap'],
    ['Continue at the cap', { tail: ['owner'], steps: ORCHESTRATE_MAX_STEPS, cause: 'continue' }, 'cap'],
    // An answer given while the step ran: its `next: owner` was asked of an answer already given.
    ['next: owner answered during the step', { tail: ['owner'], answeredSinceStep: true }, 'enqueue-step'],
    [
      'next: blocked answered during the step',
      { tail: ['blocked'], answeredSinceStep: true },
      'enqueue-step',
    ],
    [
      'next-missing answered during the step (an answer is about an item)',
      { tail: ['next-missing'], answeredSinceStep: true },
      'wait-owner',
    ],
  ])('%s → %s', (_, input, decision) => {
    expect(wakeDecisionOf({ ...BASE, ...input }).decision).toBe(decision);
  });

  const REASON_TAILS: readonly [OrchestrationWaitReason, readonly StepOutcome[]][] = [
    ['owner', ['owner']],
    ['next-missing', ['next-missing']],
    ['step-lost', ['lost', 'lost']],
    ['step-cancelled', ['cancelled']],
    ['item-not-workable', ['blocked']],
  ];

  it.each(CAUSES.flatMap((cause) => REASON_TAILS.map(([reason, tail]) => [cause, reason, tail] as const)))(
    'a %s wake of a run waiting on %s',
    (cause, reason, tail) => {
      const verdict = wakeDecisionOf({ ...BASE, tail, cause });
      if (releases(cause, reason)) {
        expect(verdict).toEqual({ decision: 'enqueue-step', reason: null });
      } else {
        expect(verdict).toEqual({ decision: 'wait-owner', reason });
      }
    },
  );

  it('carries no reason with any decision but wait-owner', () => {
    expect(wakeDecisionOf(BASE).reason).toBeNull();
    expect(wakeDecisionOf({ ...BASE, paused: true, tail: ['owner'] }).reason).toBeNull();
    expect(wakeDecisionOf({ ...BASE, steps: ORCHESTRATE_MAX_STEPS, tail: ['owner'] }).reason).toBeNull();
  });

  it('caps at 20', () => {
    expect(ORCHESTRATE_MAX_STEPS).toBe(20);
    expect(wakeDecisionOf({ ...BASE, steps: 19 }).decision).toBe('enqueue-step');
    expect(wakeDecisionOf({ ...BASE, steps: 20 }).decision).toBe('cap');
  });
});
