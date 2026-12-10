import { jobWatchFixture, runJobFixture, runStepFixture } from '@console/entities/orchestration';
import type { JobDto, JobWatchDto, OrchestrationRunChildDto } from '@shared/contracts';
import { moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { RunChild } from './run-child';
import { RunStep } from './run-step';

// The S16/S17 states of the UX addendum to #1036 (#1320 S3): a held step (collapsed, the line under its toggle) and a
// held child (the line after its elapsed time), each with the same watch report. Times are relative to when the story
// opens, so «идёт 18 мин» reads as it would live. Resize to 390 px for the phone layout.

const MIN = 60_000;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();

function held(watch: JobWatchDto | null, overrides: Partial<JobDto> = {}): JobDto {
  return runJobFixture({
    state: 'running',
    claimedAt: ago(18 * MIN),
    startedAt: ago(18 * MIN),
    finishedAt: null,
    leaseUntil: ago(-5 * MIN),
    result: null,
    watch,
    ...overrides,
  });
}

interface Args {
  readonly step: JobDto;
  readonly child: JobDto;
}

const meta: Meta<Args> = {
  title: 'Widgets/Run view/Watch line',
  decorators: [moduleMetadata({ imports: [RunChild, RunStep] })],
  render: (args) => ({
    props: {
      step: runStepFixture({ n: 3, job: args.step, next: null }),
      child: {
        job: { ...args.child, id: '01M6YSNJ00000000000000T001', kind: 'task', role: 'dev', items: [412] },
        prNumber: 455,
      } satisfies OrchestrationRunChildDto,
      now: Date.now(),
    },
    template: `
      <div style="display: flex; flex-direction: column; gap: var(--space-4); max-width: var(--sheet-full-w)">
        <tc-run-step [step]="step" [nowMs]="now" repo="geeera/team-console" />
        <tc-run-child [child]="child" [nowMs]="now" repo="geeera/team-console" />
      </div>
    `,
  }),
};

export default meta;
type Story = StoryObj<Args>;

const live = (watch: Partial<JobWatchDto>): Args => ({
  step: held(jobWatchFixture(watch)),
  child: held(jobWatchFixture(watch)),
});

const final = (metrics: Record<string, unknown>): Args => {
  const job = runJobFixture({ state: 'finished', result: { summary: 'Готово.', metrics } });
  return { step: job, child: job };
};

/** S16a: 186k of 300k, no chip. */
export const ContextNormal: Story = { args: live({}) };

/** S16a after a restart: «· сессия 2». */
export const ContextSecondSession: Story = {
  args: live({ sessions: 2, restarts: 1, contextTokens: 42_000 }),
};

/** S16b: the runner says the context is past 80 %. */
export const NearLimit: Story = { args: live({ state: 'near-limit', contextTokens: 251_000 }) };

/** S16c: the session writes its handoff. */
export const HandingOff: Story = { args: live({ state: 'handoff', contextTokens: 302_000 }) };

/** S16d: the fresh session starts; the fill drops on its next report. */
export const Restarting: Story = { args: live({ state: 'restarting', contextTokens: 302_000 }) };

/** S17a: quiet for 12 minutes. */
export const Silent: Story = { args: live({ state: 'silent', silentForSeconds: 720 }) };

/** S17b: the runner reminded the session once. */
export const Reminded: Story = { args: live({ state: 'nudged', nudges: 1 }) };

/** S17c: the runner gave up; the job finishes a moment later. */
export const GaveUpLive: Story = { args: live({ state: 'escalated', nudges: 2 }) };

/** Before the first reply: the chip alone. */
export const BeforeFirstReply: Story = {
  args: live({ state: 'silent', contextTokens: 0, silentForSeconds: 600 }),
};

/** S11: the lease lapsed: the numbers stay, the chip goes, the S11 note explains. */
export const LeaseLapsed: Story = {
  args: {
    step: held(jobWatchFixture({ state: 'near-limit' }), { leaseUntil: ago(2 * MIN) }),
    child: held(jobWatchFixture({ state: 'near-limit' }), { leaseUntil: ago(2 * MIN) }),
  },
};

/** S16e: a finished job that restarted once and was reminded once. */
export const FinishedWithHistory: Story = { args: final({ sessions: 2, restarts: 1, nudges: 1 }) };

/** S17d: a finished job the runner gave up on. */
export const GaveUpFinished: Story = {
  args: final({ sessions: 1, restarts: 0, nudges: 2, stall: 'escalated' }),
};

/** An older runner: no watch at all, the rows look as before #1320. */
export const NoWatch: Story = { args: { step: held(null), child: held(null) } };
