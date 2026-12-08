import { env } from 'cloudflare:test';
import { ROLE_MODELS, jobModelOf, resolveTeamConfig, type RunnerRole } from '@shared/contracts';
import { CONFIG, projectWithRevision } from '../../testing/team-config-kit';
import { seedGitHubProject } from '../../testing/tracker-kit';
import { jobModelOfRecord } from './resolved-view';

const ROLES = Object.keys(ROLE_MODELS) as RunnerRole[];

describe('jobModelOfRecord (#783 S1)', () => {
  it.each(ROLES)(
    'reads %s’s model from the revision the claim stamped, as the runner launched it',
    async (role) => {
      const projectSlug = await projectWithRevision();
      // The view the claim answered with, which the runner's plan took the model from.
      const claimView = resolveTeamConfig(CONFIG, { revision: 1, accessSource: 'subscription' });
      await expect(jobModelOfRecord(env.DB, { projectSlug, role, teamConfigRevision: 1 })).resolves.toBe(
        jobModelOf(role, claimView),
      );
    },
  );

  it('follows a role override and keeps a switched-off role’s model', async () => {
    const projectSlug = await projectWithRevision();
    const modelOf = (role: string) => jobModelOfRecord(env.DB, { projectSlug, role, teamConfigRevision: 1 });
    await expect(modelOf('reviewer')).resolves.toBe('claude-opus-5-5');
    await expect(modelOf('pm')).resolves.toBe('claude-sonnet-5');
    await expect(modelOf('dev-heavy')).resolves.toBe('claude-opus-5-5');
  });

  it.each(ROLES)('falls back to ROLE_MODELS for %s on a job claimed without a revision', async (role) => {
    const projectSlug = await seedGitHubProject();
    await expect(jobModelOfRecord(env.DB, { projectSlug, role, teamConfigRevision: null })).resolves.toBe(
      ROLE_MODELS[role],
    );
  });

  it('answers null for a role no runner launches', async () => {
    const projectSlug = await seedGitHubProject();
    await expect(
      jobModelOfRecord(env.DB, { projectSlug, role: 'architect', teamConfigRevision: null }),
    ).resolves.toBeNull();
  });
});
