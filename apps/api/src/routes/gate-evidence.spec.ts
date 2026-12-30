import { env } from 'cloudflare:test';
import type { GateSourceStatusDto } from '@shared/contracts';
import {
  gateWorld,
  HEAD,
  NUMBER,
  OLD_HEAD,
  P,
  recordVerdict,
  repository,
  type Gate,
  type Repository,
} from '../testing/gate-kit';
import {
  jobActor,
  pullRequestsGitHub,
  seedGitHubProject,
  seedPullRequest,
  seedTrackerProject,
  send,
  slugOf,
} from '../testing/tracker-kit';
import { GATE_EVIDENCE_WRITES_PER_WINDOW } from './gate-evidence';

// #1567: the owner's two records through the whole app. What counts later is `gate-evidence.repo.spec.ts`; the switch
// itself is `pr-gate.spec.ts`.

const auditsOf = async (slug: string, kind: string): Promise<unknown[]> => {
  const { results } = await env.DB.prepare(`SELECT details FROM audit_events WHERE target = ?1 AND kind = ?2`)
    .bind(slug, kind)
    .all<{ details: string }>();
  return results.map((row) => JSON.parse(row.details) as unknown);
};

async function rowsOf(table: 'gate_confirmations' | 'gate_rehearsals', slug: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE project_slug = ?1`)
    .bind(slug)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

describe('POST …/prs/:number/gate-confirmations', () => {
  const confirm = (
    gate: Gate,
    body: unknown,
    options: { world?: Repository; job?: ReturnType<typeof jobActor> } = {},
  ): Promise<Response> => {
    const { github } = pullRequestsGitHub(() => gate.headRef, repository(options.world));
    return send('POST', `${P}/${gate.project.slug}/prs/${String(NUMBER)}/gate-confirmations`, body, {
      github,
      ...(options.job === undefined ? {} : { job: options.job }),
    });
  };

  async function expectRefused(gate: Gate, response: Response, status: number, slug: string): Promise<void> {
    expect(response.status).toBe(status);
    expect(await slugOf(response)).toBe(slug);
    expect(await rowsOf('gate_confirmations', gate.project.slug)).toBe(0);
    expect(await auditsOf(gate.project.slug, 'project.gate-merge-confirmed')).toEqual([]);
  }

  it('records what the owner read, with one audit row', async () => {
    const gate = await gateWorld();
    const qa = await recordVerdict(gate, 'qa', 'approved');
    const response = await confirm(gate, { headSha: HEAD, verdictIds: [qa] });
    expect(response.status).toBe(201);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toMatchObject({ number: NUMBER, headSha: HEAD });
    expect(await auditsOf(gate.project.slug, 'project.gate-merge-confirmed')).toEqual([
      { pr: NUMBER, headSha: HEAD, verdictIds: [qa] },
    ]);
    const row = await env.DB.prepare(
      `SELECT head_sha, base_ref, verdict_ids, needed_security FROM gate_confirmations WHERE project_slug = ?1`,
    )
      .bind(gate.project.slug)
      .first();
    expect(row).toEqual({
      head_sha: HEAD,
      base_ref: 'dev',
      verdict_ids: JSON.stringify([qa]),
      needed_security: 0,
    });
  });

  it('marks a pull request that needed SECURITY, and takes no confirmation without that verdict', async () => {
    const gate = await gateWorld(['security']);
    const qa = await recordVerdict(gate, 'qa', 'approved');
    await expectRefused(
      gate,
      await confirm(gate, { headSha: HEAD, verdictIds: [qa] }),
      409,
      'gate-not-passed',
    );
    const security = await recordVerdict(gate, 'security', 'approved');
    await expectRefused(
      gate,
      await confirm(gate, { headSha: HEAD, verdictIds: [qa] }),
      409,
      'gate-verdicts-changed',
    );
    expect((await confirm(gate, { headSha: HEAD, verdictIds: [security, qa] })).status).toBe(201);
    const row = await env.DB.prepare(`SELECT needed_security FROM gate_confirmations WHERE project_slug = ?1`)
      .bind(gate.project.slug)
      .first<{ needed_security: number }>();
    expect(row?.needed_security).toBe(1);
  });

  it('refuses another head, a replaced verdict and one that does not count', async () => {
    const gate = await gateWorld();
    const old = await recordVerdict(gate, 'qa', 'approved', { createdAt: '2026-12-02T09:00:00.000Z' });
    const qa = await recordVerdict(gate, 'qa', 'approved');
    const extra = await recordVerdict(gate, 'reviewer', 'approved');
    for (const body of [
      { headSha: OLD_HEAD, verdictIds: [qa] },
      { headSha: HEAD, verdictIds: [old] },
      { headSha: HEAD, verdictIds: [qa, extra] },
    ]) {
      await expectRefused(gate, await confirm(gate, body), 409, 'gate-verdicts-changed');
    }
  });

  it('refuses while the console’s gate does not pass', async () => {
    const gate = await gateWorld();
    const qa = await recordVerdict(gate, 'qa', 'approved');
    await env.DB.prepare(`UPDATE pull_requests SET ci_state = 'failure' WHERE project_slug = ?1`)
      .bind(gate.project.slug)
      .run();
    await expectRefused(
      gate,
      await confirm(gate, { headSha: HEAD, verdictIds: [qa] }),
      409,
      'gate-not-passed',
    );
  });

  it('refuses a merged pull request: what was read after the merge counts for nothing', async () => {
    const gate = await gateWorld();
    const qa = await recordVerdict(gate, 'qa', 'approved');
    await env.DB.prepare(`UPDATE pull_requests SET state = 'merged' WHERE project_slug = ?1`)
      .bind(gate.project.slug)
      .run();
    const response = await confirm(gate, { headSha: HEAD, verdictIds: [qa] });
    expect(response.status).toBe(409);
    expect(await rowsOf('gate_confirmations', gate.project.slug)).toBe(0);
  });

  it('answers 422 naming the field, before it reads GitHub', async () => {
    const gate = await gateWorld();
    const response = await confirm(gate, { headSha: HEAD, verdictIds: [] });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ field: 'verdictIds' });
  });

  it('refuses a project that has not moved to the console', async () => {
    const slug = await seedGitHubProject();
    await seedPullRequest(slug, NUMBER, { headSha: HEAD });
    const response = await send('POST', `${P}/${slug}/prs/${String(NUMBER)}/gate-confirmations`, {
      headSha: HEAD,
      verdictIds: ['01M6YSNJ000000000000000001'],
    });
    expect(response.status).toBe(409);
    expect(await slugOf(response)).toBe('tracker-not-cut-over');
  });

  it('is never a job’s', async () => {
    const gate = await gateWorld();
    const qa = await recordVerdict(gate, 'qa', 'approved');
    const body = { headSha: HEAD, verdictIds: [qa] };
    await expectRefused(
      gate,
      await confirm(gate, body, { job: jobActor('orchestrator') }),
      403,
      'owner-only',
    );
  });

  it('answers 429 past the hour’s limit', async () => {
    const gate = await gateWorld();
    for (let index = 0; index < GATE_EVIDENCE_WRITES_PER_WINDOW; index += 1) {
      await send('POST', `${P}/${gate.project.slug}/gate-rehearsals`, { projectSlug: 'no-such-project' });
    }
    const limited = await confirm(gate, { headSha: HEAD, verdictIds: ['01M6YSNJ000000000000000001'] });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).not.toBeNull();
  });
});

describe('POST …/gate-rehearsals', () => {
  const record = (slug: string, projectSlug: string): Promise<Response> =>
    send('POST', `${P}/${slug}/gate-rehearsals`, { projectSlug });

  it('records a project where a review sent one pull request back and an approved head was merged', async () => {
    const { slug } = await seedTrackerProject();
    const rehearsal = await gateWorld();
    const early = await record(slug, rehearsal.project.slug);
    expect(early.status).toBe(409);
    expect(await slugOf(early)).toBe('gate-rehearsal-incomplete');

    await recordVerdict(rehearsal, 'qa', 'changes-requested', { createdAt: '2026-12-02T09:00:00.000Z' });
    await recordVerdict(rehearsal, 'qa', 'approved');
    await env.DB.batch([
      env.DB.prepare(`UPDATE jobs SET state = 'finished' WHERE project_slug = ?1`).bind(
        rehearsal.project.slug,
      ),
      env.DB.prepare(`UPDATE pull_requests SET state = 'merged' WHERE project_slug = ?1`).bind(
        rehearsal.project.slug,
      ),
    ]);
    const response = await record(slug, rehearsal.project.slug);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ projectSlug: rehearsal.project.slug });
    expect(await auditsOf(slug, 'project.gate-rehearsal-recorded')).toEqual([
      { rehearsal: rehearsal.project.slug },
    ]);
    const status = await send('GET', `${P}/${slug}/gate-source`);
    expect(((await status.json()) as GateSourceStatusDto).evidence).toMatchObject({
      rehearsal: { projectSlug: rehearsal.project.slug },
      confirmedMerges: 0,
      met: false,
    });
    // The project itself is never its own rehearsal.
    expect((await record(rehearsal.project.slug, rehearsal.project.slug)).status).toBe(409);
  });

  it('refuses a project that has not moved to the console and a body without a project', async () => {
    const early = await record(await seedGitHubProject(), 'sandbox');
    expect(await slugOf(early)).toBe('tracker-not-cut-over');
    const { slug } = await seedTrackerProject();
    const invalid = await send('POST', `${P}/${slug}/gate-rehearsals`, {});
    expect(invalid.status).toBe(422);
    expect(await rowsOf('gate_rehearsals', slug)).toBe(0);
  });
});
