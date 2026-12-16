import { provideRouter } from '@angular/router';
import {
  teamGraphFixture,
  TeamGraphApi,
  type TeamGraphFixtureOverrides,
  type TeamGraphResult,
  type TeamGraphRunState,
} from '@console/entities/team-graph';
import {
  TeamConfigClient,
  type TeamConfigLoadResult,
  type TeamConfigSaveResult,
} from '@console/entities/team-config';
import {
  presetViewOf,
  resolveTeamConfig,
  type TeamConfig,
  type TeamConfigDto,
  type TeamGraphDto,
} from '@shared/contracts';
import { applicationConfig, moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { TeamGraph } from './team-graph';

// The team graph's states (UX spec #781 §4, G0–G13) on Пульт, over fake reads: no request leaves Storybook. These
// replace the `design-781` prototype of the design PR (#1149). Live stories merge every few seconds so the «Влито»
// stamp can be seen; the toolbar's motion switch shows it under reduced motion.

// The kit Storybook's toolbar globals (`.storybook/stories.ts`); repeated here rather than imported across projects.
const phone = { globals: { viewport: { value: 'iphone', isRotated: false } } } satisfies Partial<Story>;
const dark = { globals: { theme: 'dark' } } satisfies Partial<Story>;
const reduced = { globals: { motion: 'reduce' } } satisfies Partial<Story>;

const MIN = 60_000;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();

const RUNNING: TeamGraphRunState = { phase: 'running', step: 3, maxSteps: 20, waitsForOwner: false };

interface Fakes {
  readonly graph: TeamGraphDto | 'pending' | 'error' | 'forbidden';
  readonly config?: Partial<TeamConfig>;
  /** Every later read merges one more pull request: the stamp lands on each. */
  readonly mergesLive?: boolean;
  /** Later reads fail: the stale note over the first graph. */
  readonly thenFail?: boolean;
  /** The Worker's owner signal on the team-config read (#1156); the quick edit follows it. */
  readonly canManage?: boolean;
  /** How every quick save ends; by default it lands as the next revision. */
  readonly saveAs?: Exclude<TeamConfigSaveResult['kind'], 'saved'>;
}

function withFakes(fakes: Fakes) {
  let reads = 0;
  const read = async (): Promise<TeamGraphResult> => {
    reads += 1;
    const graph = fakes.graph;
    if (graph === 'pending') {
      return new Promise(() => undefined);
    }
    if (graph === 'error' || graph === 'forbidden') {
      return { ok: false, failure: graph };
    }
    if (reads > 1 && fakes.thenFail === true) {
      return { ok: false, failure: 'offline' };
    }
    if (fakes.mergesLive === true) {
      return {
        ok: true,
        value: { ...graph, merge: { ...graph.merge, merged: graph.merge.merged + reads - 1 } },
      };
    }
    return { ok: true, value: graph };
  };
  let stored: TeamConfig = { schema: 'team-config/v1', ...fakes.config };
  let revision = 12;
  const viewOf = (): TeamConfigDto => ({
    config: stored,
    revision,
    preset: presetViewOf(stored),
    // As the Worker answers (#1428): a member is not sent the budget.
    ...(fakes.canManage === false ? {} : { budget: { monthly_usd: null } }),
    resolved: resolveTeamConfig(stored, { revision, accessSource: 'subscription' }),
    updatedAt: null,
    updatedBy: null,
    updatedByName: null,
    reason: null,
    canManage: fakes.canManage ?? true,
    subscriptionBlocked: false,
  });
  const config = {
    load: async (): Promise<TeamConfigLoadResult> => ({ ok: true, view: viewOf() }),
    save: async (_slug: string, _revision: number, next: TeamConfig): Promise<TeamConfigSaveResult> => {
      await new Promise((done) => setTimeout(done, 400));
      if (fakes.saveAs === 'stale') {
        // Someone else saved a revision meanwhile; the reload shows it.
        revision += 1;
        return { kind: 'stale' };
      }
      if (fakes.saveAs !== undefined) {
        return fakes.saveAs === 'invalid'
          ? { kind: 'invalid', field: 'roles.dev-heavy.model' }
          : { kind: fakes.saveAs };
      }
      stored = next;
      revision += 1;
      return { kind: 'saved', view: viewOf() };
    },
  };
  return applicationConfig({
    providers: [
      provideRouter([]),
      { provide: TeamGraphApi, useValue: { get: read } },
      { provide: TeamConfigClient, useValue: config },
    ],
  });
}

/** A run at step 3: two developers at work and one waiting, QA reviewing, a PR waiting at the merge. */
function busy(overrides: TeamGraphFixtureOverrides = {}): TeamGraphDto {
  const { roles, gates, ...rest } = overrides;
  return teamGraphFixture({
    window: 'run',
    windowStart: ago(72 * MIN),
    roles: {
      orchestrator: { running: 1 },
      dev: { running: 2, queued: 1, items: [412, 418, 420] },
      qa: { running: 1, items: [455] },
      architect: { running: 1 },
      ...roles,
    },
    gates: {
      reviewer: { lastVerdict: 'APPROVED', lastAt: ago(10 * MIN) },
      ...gates,
    },
    queue: { approved: 7 },
    merge: { open: 3, passed: 1, waitingVerdicts: 1, blockedCi: 0, merged: 3 },
    owner: { openQuestions: 0 },
    ...rest,
  });
}

interface Args {
  readonly run: TeamGraphRunState | null;
  readonly canManage: boolean;
  readonly startedAt: string | null;
}

const meta: Meta<TeamGraph & Args> = {
  title: 'Widgets/Team graph',
  component: TeamGraph,
  decorators: [moduleMetadata({ imports: [TeamGraph] })],
  args: { run: RUNNING, canManage: true, startedAt: ago(72 * MIN) },
  render: (args) => ({
    props: args,
    template: `<tc-team-graph slug="team-console" [run]="run" [canManage]="canManage" [startedAt]="startedAt" />`,
  }),
  parameters: { layout: 'padded' },
};

export default meta;
type Story = StoryObj<TeamGraph & Args>;

/** G2: a run at step 3 — counts, tiers, the load ring, breathing nodes and particles; a merge lands every read. */
export const Running: Story = { decorators: [withFakes({ graph: busy(), mergesLive: true })] };
export const RunningDark: Story = { ...Running, ...dark };
export const RunningReducedMotion: Story = { ...Running, ...reduced };
export const RunningPhone: Story = { ...Running, ...phone };

/** A stage's details beside the graph (Mac) — the text equivalent of the node, with «Настроить роль». */
const openDevelopers: NonNullable<Story['play']> = async ({ canvas, userEvent }) => {
  await userEvent.click(await canvas.findByRole('button', { name: /^Разработчики|^Developers/ }));
};

export const Details: Story = { decorators: [withFakes({ graph: busy() })], play: openDevelopers };
/** The same on the iPhone: a sheet. */
export const DetailsPhone: Story = { ...Details, ...phone };
/** A gate's details: its rule, the reviewer's context and the last verdict. */
export const GateDetails: Story = {
  decorators: [withFakes({ graph: busy(), config: { gates: { qa: 'code', reviewer: 'always' } } })],
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /^Ревью|^Review/ }));
  },
};

/** Variant Б (#1156): the owner switches «сложные» off; the node changes from the answer, with Undo. */
const switchHeavyOff: NonNullable<Story['play']> = async (context) => {
  await openDevelopers(context);
  const panel = context.canvasElement.querySelector<HTMLElement>('[data-role="dev-heavy"]');
  const toggle = panel?.querySelector<HTMLButtonElement>('[data-testid="quick-switch"]');
  if (toggle !== null && toggle !== undefined) {
    await context.userEvent.click(toggle);
  }
};
export const QuickEditSaved: Story = { decorators: [withFakes({ graph: busy() })], play: switchHeavyOff };
export const QuickEditSavedPhone: Story = { ...QuickEditSaved, ...phone };
/** 412: changed elsewhere — the panel reloads, nothing is overwritten. */
export const QuickEditConflict: Story = {
  decorators: [withFakes({ graph: busy(), saveAs: 'stale' })],
  play: switchHeavyOff,
};
/** No answer: an error with Retry, the switch back where it was. */
export const QuickEditOffline: Story = {
  decorators: [withFakes({ graph: busy(), saveAs: 'failed' })],
  play: switchHeavyOff,
};
/** 403: no longer the owner — the details turn read-only. */
export const QuickEditForbidden: Story = {
  decorators: [withFakes({ graph: busy(), saveAs: 'forbidden' })],
  play: switchHeavyOff,
};
/** Security: no switch, only its reason; the model list has no Fable. */
export const SecurityDetails: Story = {
  decorators: [withFakes({ graph: busy() })],
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /^Безопасность|^Security/ }));
  },
};

/** G3: the run waits for the owner — «Вы» in warning, the dashed edge from the orchestrator. */
export const WaitingForYou: Story = {
  args: { run: { ...RUNNING, phase: 'waiting', waitsForOwner: true } },
  decorators: [withFakes({ graph: busy({ owner: { openQuestions: 1 } }) })],
};
export const WaitingForYouPhone: Story = { ...WaitingForYou, ...phone };

/** G4: a failed and a lost task — danger chips, the run goes on. */
export const Problem: Story = {
  decorators: [
    withFakes({ graph: busy({ roles: { 'dev-light': { failed: 1 }, qa: { lost: 1, running: 1 } } }) }),
  ],
};
export const ProblemPhone: Story = { ...Problem, ...phone };

/** G5: the team is paused — counts kept, nothing moves, the pulse held still. */
export const Paused: Story = {
  args: { run: { ...RUNNING, phase: 'paused' } },
  decorators: [withFakes({ graph: busy() })],
};
export const PausedDark: Story = { ...Paused, ...dark };

/** G6: the runner is offline — the runners line in warning, queued work waits for it. */
export const RunnerOffline: Story = {
  decorators: [withFakes({ graph: busy({ runnerAvailability: 'offline' }) })],
};

/** G1: never ran — every stage free, the hint under the graph. */
export const Idle: Story = {
  args: { run: { phase: 'never', step: 0, maxSteps: 20, waitsForOwner: false }, startedAt: null },
  decorators: [withFakes({ graph: teamGraphFixture({ queue: { approved: 4 } }) })],
};
export const IdlePhone: Story = { ...Idle, ...phone };

/** G7: the run ended — today's counts in the window, the orchestrator not started. */
export const Ended: Story = {
  args: { run: { phase: 'ended', step: 0, maxSteps: 20, waitsForOwner: false }, startedAt: null },
  decorators: [
    withFakes({
      graph: teamGraphFixture({ merge: { open: 0, passed: 0, waitingVerdicts: 0, blockedCi: 0, merged: 5 } }),
    }),
  ],
};

/** G8: the next read failed — the graph as last read, stamped with its time, and still. */
export const Stale: Story = { decorators: [withFakes({ graph: busy(), thenFail: true })] };

/** G0: the first read is on its way — the shape only. */
export const Loading: Story = { args: { run: null }, decorators: [withFakes({ graph: 'pending' })] };
export const LoadingPhone: Story = { ...Loading, ...phone };

/** G9: the first read failed, and a forbidden one. */
export const LoadError: Story = { decorators: [withFakes({ graph: 'error' })] };
export const Forbidden: Story = { decorators: [withFakes({ graph: 'forbidden' })] };

/** G10: a member — the same graph and details, no «Настроить». */
export const Member: Story = {
  args: { canManage: false },
  decorators: [withFakes({ graph: busy(), canManage: false })],
  play: openDevelopers,
};
export const MemberPhone: Story = { ...Member, ...phone };

/** G11 and G12: a switched-off tier and helper, a gate on «только код». */
export const SwitchedOff: Story = {
  decorators: [
    withFakes({
      graph: busy(),
      config: {
        roles: {
          'dev-heavy': { enabled: false },
          'ux-designer': { enabled: false },
          scribe: { enabled: false },
        },
        gates: { qa: 'code' },
      },
    }),
  ],
};

/** G13: busy beyond the chips — three items and «+N». */
export const Busy: Story = {
  decorators: [
    withFakes({
      graph: busy({
        roles: {
          dev: { running: 3, queued: 4, items: [401, 402, 403] },
          'dev-heavy': { running: 1, items: [409] },
        },
      }),
    }),
  ],
};
