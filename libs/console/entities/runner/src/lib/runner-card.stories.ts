import { TranslocoPipe } from '@console/shared/i18n';
import { Button } from '@console/shared/ui';
import type { RunnerDto } from '@shared/contracts';
import { moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { RunnerCard } from './runner-card';
import { RUNNER_FIXTURE_IDS, runnerFixture } from './runner.fixture';

interface Args {
  readonly runner: RunnerDto;
  readonly minimumVersion: string | null;
  readonly withActions: boolean;
}

const meta: Meta<Args> = {
  title: 'Entities/Runner card',
  decorators: [moduleMetadata({ imports: [Button, RunnerCard, TranslocoPipe] })],
  render: (args) => ({
    props: args,
    template: `
      <div style="max-width: calc(var(--sidebar-w) * 2)">
        <tc-runner-card [runner]="runner" [minimumVersion]="minimumVersion">
          @if (withActions) {
            <span tc-runner-actions style="display: flex; flex-wrap: wrap; gap: var(--space-2)">
              <button tc-button size="sm" type="button">{{ 'runners.projects.edit' | transloco }}</button>
              <button tc-button size="sm" type="button" variant="danger-outline" style="margin-inline-start: auto">{{ 'runners.revoke.open' | transloco }}</button>
            </span>
          }
        </tc-runner-card>
      </div>
    `,
  }),
  args: { runner: runnerFixture(), minimumVersion: '0.2.0', withActions: true },
};

export default meta;
type Story = StoryObj<Args>;

/** On the owner's Mac, polled a minute ago (#464). */
export const Online: Story = {};
export const Offline: Story = { args: { runner: runnerFixture({ online: false }) } };
/** Enrolled, never called since: the code was used but the daemon is not running. */
export const NeverSeen: Story = {
  args: { runner: runnerFixture({ online: false, lastSeenAt: null, lastSeenCountry: null }) },
};
/** Below `RUNNER_MINIMUM_VERSION`: the chip and the minimum beside the version. */
export const BelowMinimum: Story = {
  args: { runner: runnerFixture({ version: '0.1.0', belowMinimum: true }) },
};
/** Threat model C4 detection: a call from a new country. */
export const Suspect: Story = {
  args: { runner: runnerFixture({ suspect: { at: '2026-11-11T09:40:00.000Z', reason: 'new-country' } }) },
};
/** #571: hit the Claude usage limit; claims nothing until the reset time, then resumes on its own. */
export const UsageLimit: Story = {
  args: {
    runner: runnerFixture({
      online: false,
      pause: { reason: 'usage-limit', until: '2026-11-11T14:30:00.000Z' },
    }),
  },
};
export const RateLimit: Story = {
  args: { runner: runnerFixture({ pause: { reason: 'rate-limit', until: '2026-11-11T10:20:00.000Z' } }) },
};
export const Container: Story = {
  args: {
    runner: runnerFixture({
      id: RUNNER_FIXTURE_IDS.vps,
      name: 'Hetzner VPS',
      isolation: 'container',
      host: { os: 'linux', arch: 'x64', hostname: 'vps-1' },
      capabilities: { local: false, maxConcurrency: 2 },
      allowedProjects: ['team-console', 'storify'],
    }),
  },
};
export const NoProjects: Story = { args: { runner: runnerFixture({ allowedProjects: [] }) } };
/** #775: every project of the account, present and future; the card lists what it serves now. */
export const AllProjects: Story = {
  args: {
    runner: runnerFixture({
      projectScope: 'all',
      allowedProjects: [],
      servedProjects: [
        { slug: 'team-console', accessSource: 'subscription', fit: true },
        { slug: 'storify', accessSource: 'subscription', fit: true },
      ],
    }),
  },
};
/** #775: a runner signed in with a subscription cannot run an API-key project; the mark says so before the first claim. */
export const UnfitProject: Story = {
  args: {
    runner: runnerFixture({
      projectScope: 'all',
      allowedProjects: [],
      capabilities: { local: true, maxConcurrency: 1, accessSources: ['subscription'] },
      servedProjects: [
        { slug: 'team-console', accessSource: 'subscription', fit: true },
        { slug: 'storify', accessSource: 'api_key', fit: false },
      ],
    }),
  },
};
/** #827: enrolled before enrollers were recorded, and the caller is the sole owner: the page offers the claim. */
export const EnrollerClaimable: Story = { args: { runner: runnerFixture({ enroller: 'claimable' }) } };
/** #827: the same runner once the account has a second owner: nobody can widen it, re-enrolling is the way out. */
export const EnrollerUnrecorded: Story = { args: { runner: runnerFixture({ enroller: 'unrecorded' }) } };
/** #799: an `all` subscription runner in a two-owner account; two projects from before 0036 have no recorded creator. */
export const UnattributedProjects: Story = {
  args: { runner: runnerFixture({ projectScope: 'all', allowedProjects: [], unattributedProjects: 2 }) },
};
/** #799: the same gap from the runner's side: no enroller recorded, so D3 holds back what it would serve. */
export const UnattributedRunner: Story = {
  args: {
    runner: runnerFixture({
      enroller: 'unrecorded',
      projectScope: 'all',
      allowedProjects: [],
      unattributedProjects: 5,
    }),
  },
};
/** #668: the ephemeral identity of one GitHub Actions run, listed while the run is live. */
export const ActionsRun: Story = {
  args: {
    runner: runnerFixture({
      name: 'actions:9876543210',
      isolation: 'actions-ephemeral',
      host: { os: 'linux', arch: 'x64', hostname: 'fv-az123-456' },
      capabilities: { local: false, maxConcurrency: 1 },
      allowedProjects: ['storify'],
    }),
    withActions: false,
  },
};
export const Revoked: Story = {
  args: {
    runner: runnerFixture({ revokedAt: '2026-11-11T10:00:00.000Z', online: false }),
    withActions: false,
  },
};
