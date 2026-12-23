// Design prototype for #781 (the team as a live graph): mock data only, never shipped. The shapes here are the
// prototype's own; the production read model is `GET …/team/graph` (UX spec §7) and is designed in its own slice.

export type ModelKey = 'fable' | 'opus' | 'sonnet' | 'haiku';
export type EffortKey = 'low' | 'medium' | 'high';
export type ProtoRole =
  | 'pm'
  | 'orchestrator'
  | 'dev'
  | 'dev-light'
  | 'dev-heavy'
  | 'qa'
  | 'reviewer'
  | 'security'
  | 'architect'
  | 'ux-designer'
  | 'ui-designer'
  | 'devops'
  | 'analyst'
  | 'scribe';

export const MODEL_KEYS: readonly ModelKey[] = ['fable', 'opus', 'sonnet', 'haiku'];
export const MODEL_NAMES: Readonly<Record<ModelKey, string>> = {
  fable: 'Fable 5.1',
  opus: 'Opus 5.5',
  sonnet: 'Sonnet 5',
  haiku: 'Haiku 4.5',
};

/** The five roles the gate rests on (ADR 0006 d.6) are always on; `security` has no switch at all (ADR 0009 d.2). */
export const LOCKED_ROLES: readonly ProtoRole[] = ['pm', 'orchestrator', 'dev', 'qa', 'reviewer'];

export interface RoleConfig {
  readonly role: ProtoRole;
  readonly enabled: boolean;
  readonly model: ModelKey;
  readonly effort: EffortKey;
  readonly maxMinutes: number;
  readonly maxTurns: number;
  readonly maxParallel: number;
}

export type JobLook = 'running' | 'queued' | 'failed' | 'lost' | 'silent';

export interface LiveJob {
  /** Item number for a task, PR number for a review. */
  readonly item: number;
  readonly kind: 'task' | 'review' | 'step' | 'chat' | 'audit';
  readonly look: JobLook;
  readonly minutes: number;
  readonly pr: number | null;
  readonly role: ProtoRole;
}

export type NodeId = 'you' | 'pm' | 'queue' | 'orch' | 'devs' | 'qa' | 'reviewer' | 'security' | 'merge';
export type GateRule = 'always' | 'code';
export type Verdict = 'approved' | 'changes' | null;
export type Phase = 'running' | 'waiting' | 'paused' | 'idle' | 'ended' | 'loading' | 'stale' | 'error';
export type RunnerLook = 'ready' | 'offline' | 'paused' | 'none';

export interface GateLive {
  readonly lastVerdict: Verdict;
  /** A fresh verdict is on its way to the merge gate (lights the gate → merge edge). */
  readonly handedOver: boolean;
  /** PRs that need this gate right now (security only: «нужна для N PR»). */
  readonly neededFor: number;
}

export interface Scenario {
  readonly phase: Phase;
  readonly step: number;
  readonly maxSteps: number;
  readonly runner: RunnerLook;
  readonly isMember: boolean;
  readonly questions: number;
  readonly updatedAt: string;
  readonly pauseReason: 'budget' | 'failures' | 'owner' | null;
  readonly roles: readonly RoleConfig[];
  readonly jobs: readonly LiveJob[];
  readonly queue: { readonly approved: number; readonly devTasks: number; readonly parallelDevs: number };
  readonly gates: {
    readonly qa: GateRule;
    readonly reviewer: GateRule;
    readonly reviewerContext: 'diff' | 'repo';
    readonly reworkRounds: number;
    readonly codePaths: readonly string[];
    readonly source: 'console' | 'github';
  };
  readonly gateLive: Readonly<Record<'qa' | 'reviewer' | 'security', GateLive>>;
  readonly merge: {
    readonly waiting: number;
    readonly passed: number;
    readonly blockedCi: number;
    readonly merged: number;
    readonly window: 'run' | 'today';
  };
  readonly reworkActive: boolean;
  readonly lastRun: { readonly reason: 'done' | 'cap' | 'stopped'; readonly steps: number } | null;
  readonly elapsedMinutes?: number;
}

const role = (
  name: ProtoRole,
  model: ModelKey,
  effort: EffortKey,
  limits: readonly [number, number, number],
  enabled = true,
): RoleConfig => ({
  role: name,
  enabled,
  model,
  effort,
  maxMinutes: limits[0],
  maxTurns: limits[1],
  maxParallel: limits[2],
});

/** The `recommended` preset as the owner's project has it, with `dev-heavy` and `scribe` switched off. */
export const ROLES: readonly RoleConfig[] = [
  role('pm', 'opus', 'high', [30, 200, 1]),
  role('orchestrator', 'opus', 'medium', [20, 150, 1]),
  role('dev', 'sonnet', 'medium', [90, 400, 2]),
  role('dev-light', 'haiku', 'low', [30, 150, 1]),
  role('dev-heavy', 'fable', 'high', [120, 600, 1], false),
  role('qa', 'sonnet', 'medium', [45, 200, 2]),
  role('reviewer', 'opus', 'high', [45, 200, 2]),
  role('security', 'opus', 'high', [45, 200, 1]),
  role('architect', 'fable', 'high', [60, 300, 1]),
  role('ux-designer', 'opus', 'medium', [60, 300, 1]),
  role('ui-designer', 'opus', 'medium', [60, 300, 1]),
  role('devops', 'sonnet', 'medium', [45, 200, 1]),
  role('analyst', 'sonnet', 'low', [30, 150, 1]),
  role('scribe', 'haiku', 'low', [15, 60, 1], false),
];

const task = (
  item: number,
  look: JobLook,
  minutes: number,
  pr: number | null,
  r: ProtoRole = 'dev',
): LiveJob => ({
  item,
  kind: 'task',
  look,
  minutes,
  pr,
  role: r,
});
const review = (pr: number, look: JobLook, minutes: number, r: ProtoRole): LiveJob => ({
  item: pr,
  kind: 'review',
  look,
  minutes,
  pr,
  role: r,
});

const QUIET_GATES: Scenario['gateLive'] = {
  qa: { lastVerdict: null, handedOver: false, neededFor: 0 },
  reviewer: { lastVerdict: null, handedOver: false, neededFor: 0 },
  security: { lastVerdict: null, handedOver: false, neededFor: 0 },
};

/** Step 3 of a run: two developers at work, one waiting for a runner, QA on PR #455, review queued, 3 merged. */
export const RUNNING: Scenario = {
  phase: 'running',
  step: 3,
  maxSteps: 20,
  runner: 'ready',
  isMember: false,
  questions: 0,
  updatedAt: '15:11',
  pauseReason: null,
  roles: ROLES,
  jobs: [
    { item: 3, kind: 'step', look: 'running', minutes: 2, pr: null, role: 'orchestrator' },
    task(412, 'running', 18, 455),
    task(418, 'running', 6, null, 'dev-light'),
    task(420, 'queued', 0, null),
    review(451, 'running', 4, 'qa'),
    review(451, 'queued', 0, 'reviewer'),
    { item: 0, kind: 'audit', look: 'running', minutes: 12, pr: null, role: 'architect' },
  ],
  queue: { approved: 7, devTasks: 6, parallelDevs: 2 },
  gates: {
    qa: 'always',
    reviewer: 'always',
    reviewerContext: 'diff',
    reworkRounds: 2,
    codePaths: ['apps/**', 'libs/**'],
    source: 'console',
  },
  gateLive: {
    qa: { lastVerdict: 'approved', handedOver: true, neededFor: 0 },
    reviewer: { lastVerdict: 'changes', handedOver: false, neededFor: 0 },
    security: { lastVerdict: null, handedOver: false, neededFor: 0 },
  },
  merge: { waiting: 2, passed: 1, blockedCi: 0, merged: 3, window: 'run' },
  reworkActive: false,
  lastRun: null,
};

export const WAITING: Scenario = {
  ...RUNNING,
  phase: 'waiting',
  questions: 1,
  jobs: RUNNING.jobs.filter((job) => job.kind !== 'step'),
};

/** A task failed twice, a runner went silent on another, a rework round is under way; security needed for one PR. */
export const PROBLEM: Scenario = {
  ...RUNNING,
  step: 6,
  jobs: [
    task(412, 'failed', 31, 455),
    task(418, 'silent', 24, 459, 'dev-light'),
    task(455, 'running', 9, 455),
    review(459, 'running', 7, 'security'),
  ],
  gateLive: {
    qa: { lastVerdict: 'approved', handedOver: false, neededFor: 0 },
    reviewer: { lastVerdict: 'changes', handedOver: false, neededFor: 0 },
    security: { lastVerdict: null, handedOver: false, neededFor: 1 },
  },
  merge: { waiting: 3, passed: 0, blockedCi: 1, merged: 4, window: 'run' },
  reworkActive: true,
};

export const PAUSED: Scenario = {
  ...RUNNING,
  phase: 'paused',
  pauseReason: 'budget',
  jobs: [task(420, 'queued', 0, null), review(451, 'queued', 0, 'reviewer')],
  gateLive: QUIET_GATES,
};

export const IDLE: Scenario = {
  ...RUNNING,
  phase: 'idle',
  step: 0,
  jobs: [],
  gateLive: QUIET_GATES,
  merge: { waiting: 0, passed: 0, blockedCi: 0, merged: 0, window: 'today' },
};

export const ENDED: Scenario = {
  ...IDLE,
  phase: 'ended',
  merge: { waiting: 1, passed: 1, blockedCi: 0, merged: 5, window: 'today' },
  gateLive: {
    qa: { lastVerdict: 'approved', handedOver: false, neededFor: 0 },
    reviewer: { lastVerdict: 'approved', handedOver: false, neededFor: 0 },
    security: { lastVerdict: 'approved', handedOver: false, neededFor: 0 },
  },
  lastRun: { reason: 'done', steps: 9 },
};

export const OFFLINE_RUNNER: Scenario = {
  ...RUNNING,
  runner: 'offline',
  jobs: [
    { item: 3, kind: 'step', look: 'queued', minutes: 0, pr: null, role: 'orchestrator' },
    task(420, 'queued', 0, null),
  ],
  gateLive: QUIET_GATES,
};

export const STALE: Scenario = { ...RUNNING, phase: 'stale' };
export const LOADING: Scenario = { ...RUNNING, phase: 'loading' };
export const LOAD_ERROR: Scenario = { ...RUNNING, phase: 'error' };
export const MEMBER: Scenario = { ...RUNNING, isMember: true };
