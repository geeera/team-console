import type { Meta, StoryObj } from '@storybook/angular';
import { ReadinessCard } from './readiness-card';
import type { Readiness, ReadinessCheck } from './readiness.model';

interface Args {
  readonly readiness: Readiness | null;
  readonly base: string;
  readonly autoRefreshOver: boolean;
  readonly retrying: boolean;
}

const checks = (review: ReadinessCheck['status'], ci: ReadinessCheck['status']): ReadinessCheck[] => [
  { key: 'QA', status: 'passed' },
  { key: 'REVIEW', status: review },
  { key: 'SECURITY', status: 'not-needed' },
  { key: 'CI', status: ci },
];

const meta: Meta<Args> = {
  title: 'Entities/Readiness card',
  component: ReadinessCard,
  render: (args) => ({
    props: args,
    template: `
      <div style="max-width: var(--pane-w)">
        <tc-readiness-card [readiness]="readiness" [base]="base" [autoRefreshOver]="autoRefreshOver" [retrying]="retrying" />
      </div>
    `,
  }),
  args: {
    readiness: { kind: 'ready', reasons: [], checks: checks('passed', 'passed') },
    base: 'dev',
    autoRefreshOver: false,
    retrying: false,
  },
};

export default meta;
type Story = StoryObj<Args>;

/** #1556: the first read is on its way; still bones, the words for a screen reader. */
export const Loading: Story = { args: { readiness: null } };
/** Every required check passed on the latest version. No merge button in slice 1. */
export const Ready: Story = {};
/** What is missing, one sentence per code; an unknown code reads as the general sentence. */
export const NotReady: Story = {
  args: {
    readiness: {
      kind: 'not-ready',
      reasons: ['review-none', 'ci-fail', 'security-none', 'other'],
      checks: checks('waiting', 'failed'),
    },
  },
};
/** A verdict that cannot be confirmed: its own sentence, and the role reads «Нельзя подтвердить». */
export const VerdictUnconfirmed: Story = {
  args: {
    readiness: {
      kind: 'not-ready',
      reasons: ['review-unchecked'],
      checks: checks('unconfirmed', 'passed'),
    },
  },
};
/** CI runs: the live dot (still under reduced motion) and «Обновим сами». */
export const CiRunning: Story = {
  args: { readiness: { kind: 'ci-running', reasons: [], checks: checks('passed', 'running') } },
};
/** The 20-minute wait is over: the owner refreshes by hand. */
export const CiRunningOver: Story = { args: { ...CiRunning.args, autoRefreshOver: true } };
/** A failed, refused or older answer: never ready, «Повторить». */
export const CouldNotCheck: Story = { args: { readiness: { kind: 'unchecked', reasons: [], checks: [] } } };
export const Retrying: Story = { args: { ...CouldNotCheck.args, retrying: true } };
export const Conflict: Story = {
  args: { readiness: { kind: 'conflict', reasons: [], checks: checks('passed', 'passed') } },
};
export const Draft: Story = {
  args: { readiness: { kind: 'draft', reasons: [], checks: checks('waiting', 'running') } },
};
export const Fork: Story = {
  args: { readiness: { kind: 'fork', reasons: [], checks: checks('waiting', 'passed') } },
};
export const Merged: Story = { args: { readiness: { kind: 'merged', reasons: [], checks: [] } } };
export const Closed: Story = { args: { readiness: { kind: 'closed', reasons: [], checks: [] } } };
