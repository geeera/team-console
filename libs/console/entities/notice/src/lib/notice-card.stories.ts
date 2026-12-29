import { TranslocoPipe } from '@console/shared/i18n';
import { Button } from '@console/shared/ui';
import type { AccountNoticeDto } from '@shared/contracts';
import { moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { NoticeCard } from './notice-card';

interface Args {
  readonly notice: AccountNoticeDto;
  readonly projectNames: readonly string[];
  readonly withActions: boolean;
}

const notice = (overrides: Partial<AccountNoticeDto> = {}): AccountNoticeDto => ({
  id: '01M6YSNJ000000000000000010',
  accountId: '01M6YSNJ000000000000000001',
  kind: 'runner.scope_serving',
  payload: { projectSlug: 'storify', trigger: 'created', runnerCount: 2 },
  createdAt: '2026-11-29T09:40:00.000Z',
  readAt: null,
  ...overrides,
});

const meta: Meta<Args> = {
  title: 'Entities/Notice card',
  decorators: [moduleMetadata({ imports: [Button, NoticeCard, TranslocoPipe] })],
  render: (args) => ({
    props: args,
    template: `
      <div style="max-width: calc(var(--sidebar-w) * 2)">
        <tc-notice-card [notice]="notice" [projectNames]="projectNames">
          @if (withActions) {
            <span tc-notice-actions style="display: flex; gap: var(--space-2)">
              @if (notice.kind !== 'account.stop') {
                <a tc-button size="sm" href="#">{{ 'notices.openRunners' | transloco }}</a>
              }
              @if (notice.readAt === null) {
                <button tc-button size="sm" type="button" variant="quiet">{{ 'notices.markRead' | transloco }}</button>
              }
            </span>
          }
        </tc-notice-card>
      </div>
    `,
  }),
  args: { notice: notice(), projectNames: ['Storify'], withActions: true },
};

export default meta;
type Story = StoryObj<Args>;

/** #793: a new project an account-wide runner now serves, not read yet. */
export const UnreadCreated: Story = {};
/** A hosted project switched to subscription. */
export const UnreadSubscription: Story = {
  args: { notice: notice({ payload: { projectSlug: 'storify', trigger: 'subscription', runnerCount: 1 } }) },
};
/** Read: regular weight and a neutral edge, no mark action. */
export const Read: Story = { args: { notice: notice({ readAt: '2026-11-29T10:00:00.000Z' }) } };
/** A long project name wraps without breaking the card. */
export const LongName: Story = {
  args: {
    projectNames: ['Очень длинное название проекта, которое не помещается в одну строку на телефоне'],
    notice: notice({ payload: { projectSlug: 'storify', trigger: 'created', runnerCount: 12 } }),
  },
};
/** #1085: an account-wide runner was enrolled and now serves existing projects. */
export const UnreadEnrolled: Story = {
  args: {
    projectNames: ['Storify', 'Team Console'],
    notice: notice({
      kind: 'runner.scope_widened',
      payload: { trigger: 'enrolled', projectSlugs: ['storify', 'team-console'], projectCount: 2 },
    }),
  },
};
/** #1085: a runner re-scoped to all projects, more of them than the notice lists. */
export const UnreadRescopedMany: Story = {
  args: {
    projectNames: ['Storify', 'Team Console'],
    notice: notice({
      kind: 'runner.scope_widened',
      payload: { trigger: 'rescoped', projectSlugs: ['storify', 'team-console'], projectCount: 14 },
    }),
  },
};
/** #1612: a runner refused the project's repository. */
export const UnreadRepositoryChanged: Story = {
  args: {
    projectNames: ['Storify'],
    notice: notice({
      kind: 'runner.repository_refused',
      payload: { projectSlug: 'storify', trigger: 'repository-changed' },
    }),
  },
};
export const UnreadRepositoryOwnerChanged: Story = {
  args: {
    projectNames: ['Storify'],
    notice: notice({
      kind: 'runner.repository_refused',
      payload: { projectSlug: 'storify', trigger: 'repository-owner-changed' },
    }),
  },
};
/** #1559: an owner stopped all work of the account. */
export const UnreadWorkStopped: Story = {
  args: { projectNames: [], notice: notice({ kind: 'account.stop', payload: { trigger: 'stopped' } }) },
};
/** #1559: an owner resumed it. */
export const UnreadWorkResumed: Story = {
  args: { projectNames: [], notice: notice({ kind: 'account.stop', payload: { trigger: 'resumed' } }) },
};
