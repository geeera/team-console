import { env } from 'cloudflare:test';
import {
  OWNER_ACCOUNT_ID,
  ROLE_MODELS,
  TEAM_CONFIG_SCHEMA,
  jobModelOf,
  resolveTeamConfig,
  type RunnerRole,
  type TeamConfig,
} from '@shared/contracts';
import { newUlid } from '@worker/core';
import { jobModelOfRecord } from './resolved-view';
import { TeamConfigRepo } from './team-config.repo';

const ROLES = Object.keys(ROLE_MODELS) as RunnerRole[];

async function seedProject(): Promise<string> {
  const slug = `jm-${crypto.randomUUID().slice(0, 8)}`;
  await env.DB.prepare(
    'INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at) VALUES (?1, ?2, ?1, 0, ?3)',
  )
    .bind(slug, `acme/${slug}`, '2026-11-01T00:00:00Z')
    .run();
  return slug;
}

/** Economy, the reviewer moved to Opus, `dev-heavy` switched off: every way a revision can change a role's model. */
const CONFIG = {
  schema: TEAM_CONFIG_SCHEMA,
  preset: 'economy',
  access: { source: 'subscription' },
  roles: { reviewer: { model: 'claude-opus-5-5' }, 'dev-heavy': { enabled: false } },
} as const satisfies TeamConfig;

async function projectWithRevision(): Promise<string> {
  const slug = await seedProject();
  const at = new Date().toISOString();
  const outcome = await new TeamConfigRepo(env.DB).save({
    projectSlug: slug,
    expectedRevision: 0,
    config: CONFIG,
    diff: [{ path: 'preset', to: 'economy' }],
    reason: null,
    id: newUlid(),
    at,
    by: 'owner',
    audit: {
      accountId: OWNER_ACCOUNT_ID,
      at,
      actorKind: 'user',
      actor: 'owner',
      kind: 'team-config.changed',
      target: slug,
      details: { revision_from: 0, revision_to: 1, paths: ['preset'] },
    },
  });
  expect(outcome).toEqual({ kind: 'saved', revision: 1 });
  return slug;
}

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
    const projectSlug = await seedProject();
    await expect(jobModelOfRecord(env.DB, { projectSlug, role, teamConfigRevision: null })).resolves.toBe(
      ROLE_MODELS[role],
    );
  });

  it('answers null for a role no runner launches', async () => {
    const projectSlug = await seedProject();
    await expect(
      jobModelOfRecord(env.DB, { projectSlug, role: 'architect', teamConfigRevision: null }),
    ).resolves.toBeNull();
  });
});
