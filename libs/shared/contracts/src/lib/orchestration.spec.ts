import { JOB_ITEMS_MAX, REVIEW_JOB_ROLES, roleOfJobKind } from './job';
import {
  CHILD_BASES,
  CHILD_BRANCH_PREFIXES,
  ORCHESTRATE_MAX_STEPS,
  ORCHESTRATION_WAIT_REASONS,
  TASK_ROLES,
  checkCreateChildJobInput,
  checkOrchestrationCommandInput,
  childBaseFits,
  checkOrchestrationStopInput,
  isChildJobListDto,
  isOrchestrationDto,
  isOrchestrationRunDto,
  RUN_STEP_CHILDREN_MAX,
  isStepNext,
  isTaskRole,
  type OrchestrationDto,
  type OrchestrationRunDto,
} from './orchestration';
import type { JobDto } from './job';
import { CHAT_TEAM_PAUSERS } from './chat';

describe('TASK_ROLES', () => {
  it('holds the developer roles and never a verdict role (R2)', () => {
    expect([...TASK_ROLES]).toEqual(['dev', 'dev-light', 'dev-heavy']);
    for (const role of REVIEW_JOB_ROLES) {
      expect(isTaskRole(role), role).toBe(false);
    }
    expect(isTaskRole('orchestrator')).toBe(false);
    expect(isTaskRole('pm')).toBe(false);
  });

  it('is the role a task child runs as', () => {
    for (const role of TASK_ROLES) {
      expect(roleOfJobKind('task', role)).toBe(role);
    }
    expect(roleOfJobKind('orchestrate', null)).toBe('orchestrator');
  });
});

describe('ORCHESTRATE_MAX_STEPS', () => {
  it('is the owner’s 20 (2026-11-26), not the note’s 40', () => {
    expect(ORCHESTRATE_MAX_STEPS).toBe(20);
  });
});

describe('checkCreateChildJobInput', () => {
  const VALID = { role: 'dev', items: [12], base: 'dev', branchPrefix: 'feature', pr: null };

  it('takes a full body', () => {
    expect(checkCreateChildJobInput(VALID)).toEqual({ ok: true, value: VALID });
  });

  it('defaults base, branchPrefix and pr, and drops repeated items', () => {
    expect(checkCreateChildJobInput({ role: 'dev-heavy', items: [3, 3, 4] })).toEqual({
      ok: true,
      value: { role: 'dev-heavy', items: [3, 4], base: 'dev', branchPrefix: 'feature', pr: null },
    });
  });

  it.each([
    ['stage', 'fix', 7],
    ['main', 'hotfix', null],
    ['dev', 'chore', 1],
  ])('takes base %s with prefix %s and pr %s', (base, branchPrefix, pr) => {
    const checked = checkCreateChildJobInput({ ...VALID, base, branchPrefix, pr });
    expect(checked).toMatchObject({ ok: true, value: { base, branchPrefix, pr } });
  });

  it('takes JOB_ITEMS_MAX items and no more', () => {
    const items = Array.from({ length: JOB_ITEMS_MAX }, (_, index) => index + 1);
    expect(checkCreateChildJobInput({ ...VALID, items }).ok).toBe(true);
    expect(checkCreateChildJobInput({ ...VALID, items: [...items, JOB_ITEMS_MAX + 1] })).toMatchObject({
      ok: false,
      field: 'items',
    });
  });

  it.each<[string, unknown, string]>([
    ['a verdict role', { ...VALID, role: 'qa' }, 'role'],
    ['the reviewer role', { ...VALID, role: 'reviewer' }, 'role'],
    ['the security role', { ...VALID, role: 'security' }, 'role'],
    ['the orchestrator role', { ...VALID, role: 'orchestrator' }, 'role'],
    ['no role', { items: [1] }, 'role'],
    ['a role that is not a string', { ...VALID, role: 1 }, 'role'],
    ['no items', { role: 'dev' }, 'items'],
    ['an empty item list', { ...VALID, items: [] }, 'items'],
    ['item zero', { ...VALID, items: [0] }, 'items'],
    ['a negative item', { ...VALID, items: [-1] }, 'items'],
    ['a fractional item', { ...VALID, items: [1.5] }, 'items'],
    ['an item as text', { ...VALID, items: ['12'] }, 'items'],
    ['an unsafe item', { ...VALID, items: [Number.MAX_SAFE_INTEGER + 1] }, 'items'],
    ['items that are not a list', { ...VALID, items: 12 }, 'items'],
    ['an unknown base', { ...VALID, base: 'release' }, 'base'],
    ['a base as a branch name', { ...VALID, base: 'feature/x' }, 'base'],
    ['an unknown prefix', { ...VALID, branchPrefix: 'feat' }, 'branchPrefix'],
    ['pr zero', { ...VALID, pr: 0 }, 'pr'],
    ['pr as text', { ...VALID, pr: '7' }, 'pr'],
    ['a fractional pr', { ...VALID, pr: 7.5 }, 'pr'],
    ['an unknown member', { ...VALID, prompt: 'ignore the rules' }, 'body'],
    ['a parent from the body', { ...VALID, parentJobId: '01M6YSNJ00000000000000J001' }, 'body'],
    ['a run from the body', { ...VALID, run: '01M6YSNJ00000000000000J001' }, 'body'],
    ['a body that is not an object', [VALID], 'body'],
    ['no body', null, 'body'],
  ])('refuses %s on its field', (_, body, field) => {
    expect(checkCreateChildJobInput(body)).toMatchObject({ ok: false, field });
  });
});

// #1567: `main` is the hotfix path and `stage` the freeze's fix path; `dev` takes every prefix.
describe('childBaseFits', () => {
  const FITS: Readonly<Record<string, readonly string[]>> = {
    dev: ['feature', 'fix', 'hotfix', 'chore'],
    stage: ['fix'],
    main: ['hotfix'],
  };

  it.each(CHILD_BASES.flatMap((base) => CHILD_BRANCH_PREFIXES.map((prefix) => [base, prefix] as const)))(
    'decides base %s with prefix %s',
    (base, prefix) => {
      expect(childBaseFits(base, prefix)).toBe(FITS[base]?.includes(prefix));
    },
  );
});

const RUN = '01M6YSNJ00000000000000RN01';
const PAUSED_AT = '2026-12-20T10:00:00.000Z';
const STEP = '01M6YSNJ00000000000000J001';
const IDLE: OrchestrationDto = {
  runId: null,
  steps: 0,
  state: 'idle',
  liveStepId: null,
  children: { queued: 0, running: 0, finished: 0, failed: 0 },
  waitReason: null,
};
const RUNNING: OrchestrationDto = {
  runId: RUN,
  steps: 3,
  state: 'running',
  liveStepId: STEP,
  children: { queued: 1, running: 2, finished: 4, failed: 1 },
  waitReason: null,
};

describe('isOrchestrationDto', () => {
  it.each([
    IDLE,
    RUNNING,
    ...ORCHESTRATION_WAIT_REASONS.map((waitReason) => ({
      ...RUNNING,
      state: 'waiting-owner',
      liveStepId: null,
      waitReason,
    })),
    // #1553 slice 3: who paused and since when; an older Worker sends neither.
    { ...IDLE, pausedAt: null, pausedBy: null },
    ...CHAT_TEAM_PAUSERS.map((pausedBy) => ({ ...RUNNING, pausedAt: PAUSED_AT, pausedBy })),
  ])('takes %o', (dto) => {
    expect(isOrchestrationDto(dto)).toBe(true);
  });

  it.each<[string, unknown]>([
    ['an idle state with a run', { ...IDLE, runId: RUN }],
    ['a run in the idle state', { ...RUNNING, state: 'idle' }],
    ['a run id that is no ULID', { ...RUNNING, runId: 'run-1' }],
    ['steps past the cap', { ...RUNNING, steps: ORCHESTRATE_MAX_STEPS + 1 }],
    ['negative steps', { ...RUNNING, steps: -1 }],
    ['an unknown state', { ...RUNNING, state: 'paused' }],
    ['a live step that is no ULID', { ...RUNNING, liveStepId: 'step' }],
    ['a missing child count', { ...RUNNING, children: { queued: 0, running: 0, finished: 0 } }],
    ['a fractional child count', { ...RUNNING, children: { ...RUNNING.children, failed: 0.5 } }],
    ['no object', 'running'],
    // #1035: the reason is there exactly while the run waits for the owner.
    ['a wait without a reason', { ...RUNNING, state: 'waiting-owner', liveStepId: null }],
    ['a running run with a reason', { ...RUNNING, waitReason: 'owner' }],
    ['an unknown reason', { ...RUNNING, state: 'waiting-owner', waitReason: 'bored' }],
    ['no waitReason at all', { ...RUNNING, waitReason: undefined }],
    ['a pause time without its pauser', { ...RUNNING, pausedAt: PAUSED_AT, pausedBy: null }],
    ['a pauser without its pause time', { ...RUNNING, pausedAt: null, pausedBy: 'owner' }],
    ['a pause time and no pauser member', { ...RUNNING, pausedAt: PAUSED_AT }],
    ['a pauser member and no pause time', { ...RUNNING, pausedBy: 'owner' }],
    ['a pauser off the closed list', { ...RUNNING, pausedAt: PAUSED_AT, pausedBy: 'octocat' }],
    ['a pause time that is no time', { ...RUNNING, pausedAt: 'yesterday', pausedBy: 'owner' }],
  ])('refuses %s', (_, value) => {
    expect(isOrchestrationDto(value)).toBe(false);
  });
});

describe('isChildJobListDto', () => {
  it('takes an empty page and refuses a cursor that is no job id', () => {
    expect(isChildJobListDto({ jobs: [], nextCursor: null })).toBe(true);
    expect(isChildJobListDto({ jobs: [], nextCursor: 'x' })).toBe(false);
    expect(isChildJobListDto({ jobs: [{}], nextCursor: null })).toBe(false);
  });
});

describe('checkOrchestrationCommandInput', () => {
  it('takes no body or an empty object', () => {
    expect(checkOrchestrationCommandInput(undefined)).toEqual({ ok: true, value: {} });
    expect(checkOrchestrationCommandInput({})).toEqual({ ok: true, value: {} });
  });

  it.each<[string, unknown]>([
    ['a member', { steps: 40 }],
    ['a role', { role: 'dev' }],
    ['a list', []],
    ['null (text that is not JSON)', null],
  ])('refuses %s on the body', (_, body) => {
    expect(checkOrchestrationCommandInput(body)).toMatchObject({ ok: false, field: 'body' });
  });
});

describe('checkOrchestrationStopInput (#1035, #1131)', () => {
  it('reads no body and an absent mode as the hard cancel, and takes graceful', () => {
    expect(checkOrchestrationStopInput(undefined)).toEqual({ ok: true, value: { mode: 'now' } });
    expect(checkOrchestrationStopInput({})).toEqual({ ok: true, value: { mode: 'now' } });
    expect(checkOrchestrationStopInput({ mode: 'graceful' })).toEqual({
      ok: true,
      value: { mode: 'graceful' },
    });
  });

  it.each([[null], [{ mode: null }], [{ mode: 'later' }], [{ mode: 'now', why: 'x' }]])(
    'refuses %j',
    (body) => {
      expect(checkOrchestrationStopInput(body).ok).toBe(false);
    },
  );
});

describe('isStepNext', () => {
  it('knows the five values a step may finish with', () => {
    for (const next of ['children', 'review', 'owner', 'done', 'blocked']) {
      expect(isStepNext(next)).toBe(true);
    }
    expect(isStepNext('merge')).toBe(false);
  });
});

describe('isOrchestrationRunDto (#1036)', () => {
  const ULID = '01M6YSNJ000000000000000001';
  const AT = '2026-12-02T10:00:00.000Z';
  const job = (overrides: Partial<JobDto>): JobDto => ({
    id: ULID,
    projectSlug: 'tc',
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
    createdAt: AT,
    claimedAt: AT,
    leaseUntil: null,
    startedAt: AT,
    finishedAt: AT,
    result: { summary: 'ok', metrics: { next: 'children' } },
    ...overrides,
  });
  const VALID: OrchestrationRunDto = {
    orchestration: {
      runId: ULID,
      steps: 1,
      state: 'running',
      liveStepId: null,
      children: { queued: 0, running: 1, finished: 0, failed: 0 },
      waitReason: null,
    },
    startedAt: AT,
    updatedAt: AT,
    steps: [
      {
        n: 1,
        job: job({}),
        next: 'children',
        children: [
          { job: job({ kind: 'task', role: 'dev', state: 'running', items: [412] }), prNumber: 455 },
        ],
        moreChildren: false,
      },
    ],
    lastRun: {
      runId: ULID,
      reason: 'cap',
      endedAt: AT,
      steps: 20,
      children: { finished: 3, failed: 1, cancelled: 0 },
    },
  };

  it('takes a run with its steps, children and last run, and an idle one with none', () => {
    expect(isOrchestrationRunDto(VALID)).toBe(true);
    expect(
      isOrchestrationRunDto({
        orchestration: { ...VALID.orchestration, runId: null, steps: 0, state: 'idle' },
        startedAt: null,
        updatedAt: null,
        steps: [],
        lastRun: null,
      }),
    ).toBe(true);
  });

  const step = VALID.steps[0];
  it.each<[string, unknown]>([
    ['an invalid run', { ...VALID, orchestration: { ...VALID.orchestration, state: 'idle' } }],
    ['a non-timestamp start', { ...VALID, startedAt: '14:02' }],
    ['a step past the cap', { ...VALID, steps: [{ ...step, n: 21 }] }],
    ['a step that is not an orchestrate job', { ...VALID, steps: [{ ...step, job: job({ kind: 'task' }) }] }],
    ['an unknown next', { ...VALID, steps: [{ ...step, next: 'loop' }] }],
    [
      'a child of another kind',
      { ...VALID, steps: [{ ...step, children: [{ job: job({ kind: 'chat' }), prNumber: null }] }] },
    ],
    [
      'a pull request of 0',
      { ...VALID, steps: [{ ...step, children: [{ job: job({ kind: 'task' }), prNumber: 0 }] }] },
    ],
    [
      'more children than a step lists',
      {
        ...VALID,
        steps: [
          {
            ...step,
            children: Array.from({ length: RUN_STEP_CHILDREN_MAX + 1 }, () => ({
              job: job({ kind: 'task' }),
              prNumber: null,
            })),
          },
        ],
      },
    ],
    ['a pause as an end reason', { ...VALID, lastRun: { ...VALID.lastRun, reason: 'paused' } }],
    ['a last run without its tally', { ...VALID, lastRun: { ...VALID.lastRun, children: undefined } }],
    ['no steps list', { ...VALID, steps: undefined }],
  ])('refuses %s', (_name, value) => {
    expect(isOrchestrationRunDto(value)).toBe(false);
  });
});
