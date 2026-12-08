import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID } from '@shared/contracts';
import type { NewAuditEvent } from '../accounts/audit.repo';
import { AT, seedGitHubProject } from '../../testing/tracker-kit';
import { GateSourceRepo } from './gate-source.repo';

const repo = new GateSourceRepo(env.DB);

function auditOf(slug: string): NewAuditEvent {
  return {
    accountId: OWNER_ACCOUNT_ID,
    at: AT,
    actorKind: 'user',
    actor: 'owner',
    kind: 'project.gate-source-changed',
    target: slug,
    details: { from: 'github', to: 'console' },
  };
}

async function auditCount(slug: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT count(*) AS n FROM audit_events WHERE kind = 'project.gate-source-changed' AND target = ?1`,
  )
    .bind(slug)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

describe('GateSourceRepo', () => {
  it('reads github by default and null for an unknown project', async () => {
    const slug = await seedGitHubProject();
    await expect(repo.find(slug)).resolves.toBe('github');
    await expect(repo.find('no-such-project')).resolves.toBeNull();
  });

  it('switches with one audit row, and a repeat writes no second row', async () => {
    const slug = await seedGitHubProject();
    await expect(repo.set({ slug, gateSource: 'console', audit: auditOf(slug) })).resolves.toBe(true);
    await expect(repo.find(slug)).resolves.toBe('console');
    await expect(repo.set({ slug, gateSource: 'console', audit: auditOf(slug) })).resolves.toBe(false);
    expect(await auditCount(slug)).toBe(1);
  });
});
