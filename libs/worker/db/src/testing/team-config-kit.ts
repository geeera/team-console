import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID, TEAM_CONFIG_SCHEMA, type TeamConfig } from '@shared/contracts';
import { newUlid } from '@worker/core';
import { TeamConfigRepo } from '../lib/team-config/team-config.repo';
import { seedGitHubProject } from './tracker-kit';

/** Economy, the reviewer moved to Opus, `dev-heavy` switched off: every way a revision can change a role's model. */
export const CONFIG = {
  schema: TEAM_CONFIG_SCHEMA,
  preset: 'economy',
  access: { source: 'subscription' },
  roles: { reviewer: { model: 'claude-opus-5-5' }, 'dev-heavy': { enabled: false } },
} as const satisfies TeamConfig;

export async function projectWithRevision(): Promise<string> {
  const slug = await seedGitHubProject();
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
