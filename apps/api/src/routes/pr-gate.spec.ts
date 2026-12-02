import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID, TEAM_CONFIG_SCHEMA, type GateDto, type GateSourceDto } from '@shared/contracts';
import { RoleKeysRepo, VerdictsRepo, type NewAuditEvent } from '@worker/db';
import type { GitHubCall } from '../testing/github-kit';
import { json } from '../testing/github-kit';
import {
  jobActor,
  pullRequestsGitHub,
  seedGitHubProject,
  seedItem,
  seedPrLink,
  seedPullRequest,
  seedTrackerProject,
  send,
  type ScriptedRead,
  type SeededProject,
} from '../testing/tracker-kit';

// #1103 (2-C S2): the console's merge gate through the whole app — auth, the route matrix, the scoped lookup, D1 and
// the scripted GitHub. `@worker/gate`'s golden fixtures pin the judgement itself; these cases pin what the route
// feeds it and what it answers.

const P = '/api/v1/projects';
const NUMBER = 7;
const HEAD = 'c'.repeat(40);
const OLD_HEAD = 'd'.repeat(40);
const AT = '2026-12-02T10:00:00.000Z';

interface Gate {
  readonly project: SeededProject;
  readonly key: string;
  readonly headRef: string;
  readonly path: string;
}

/** A cut-over project with PR 7 open on `HEAD`, linked to one item and named by its branch, CI green, no fork. */
async function gateWorld(labels: readonly string[] = []): Promise<Gate> {
  const project = await seedTrackerProject();
  const { key } = await seedItem(project, labels.length > 0 ? { labels: [...labels] } : {});
  const headRef = `feature/${key.toLowerCase()}-gate`;
  await seedPullRequest(project.slug, NUMBER, { headSha: HEAD });
  await seedPrLink(project, key, NUMBER, headRef);
  await env.DB.prepare(
    `UPDATE pull_requests SET head_ref = ?3, head_sha = ?4, head_fork = 0, ci_state = 'success', ci_stale = 0
     WHERE project_slug = ?1 AND number = ?2`,
  )
    .bind(project.slug, NUMBER, headRef, HEAD)
    .run();
  return { project, key, headRef, path: `${P}/${project.slug}/prs/${String(NUMBER)}/gate` };
}

interface Repository {
  /** `project.yml` on the base branch; absent: not there. */
  readonly projectYml?: string;
  readonly files?: readonly Record<string, unknown>[];
  /** More pages of changed files follow. */
  readonly moreFiles?: boolean;
  readonly checkRuns?: readonly Record<string, unknown>[];
}

const file = (filename: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  filename,
  status: 'modified',
  additions: 1,
  deletions: 0,
  ...extra,
});

/** The scripted repository: contents, the changed files and the head's check runs; the rest is `pullRequestsGitHub`'s. */
function repository(world: Repository = {}): ScriptedRead {
  return (call: GitHubCall) => {
    const path = call.url.pathname;
    if (path.endsWith('/contents/.product-team/project.yml')) {
      if (world.projectYml === undefined) {
        return json(404, { message: 'Not Found' });
      }
      const bytes = new TextEncoder().encode(world.projectYml);
      return json(200, {
        type: 'file',
        size: bytes.length,
        sha: 'e'.repeat(40),
        encoding: 'base64',
        content: btoa(String.fromCharCode(...bytes)),
      });
    }
    if (path.endsWith(`/pulls/${String(NUMBER)}/files`)) {
      const next = world.moreFiles === true ? { Link: `<${call.url.origin}${path}?page=2>; rel="next"` } : {};
      return json(200, world.files ?? [file('docs/a.md')], next);
    }
    if (path.endsWith(`/commits/${HEAD}/check-runs`)) {
      const runs = world.checkRuns ?? [];
      return json(200, { total_count: runs.length, check_runs: runs });
    }
    return null;
  };
}

async function readGate(gate: Gate, world: Repository = {}, as?: ReturnType<typeof jobActor>) {
  const { github, stub } = pullRequestsGitHub(() => gate.headRef, repository(world));
  const response = await send('GET', gate.path, undefined, {
    github,
    ...(as === undefined ? {} : { job: as }),
  });
  return { response, stub };
}

async function gateOf(gate: Gate, world: Repository = {}): Promise<GateDto> {
  const { response } = await readGate(gate, world);
  expect(response.status).toBe(200);
  return (await response.json()) as GateDto;
}

let counter = 0;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const random = (length: number): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(length)), (byte) => ALPHABET.charAt(byte % 64)).join('');
const audit = (kind: NewAuditEvent['kind'], target: string): NewAuditEvent => ({
  accountId: OWNER_ACCOUNT_ID,
  at: AT,
  actorKind: 'job',
  actor: 'job',
  kind,
  target,
  details: {},
});

/**
 * A verdict row as S1's route records it, written through `VerdictsRepo.record` over a runner, its role key and a
 * running review job (the 0055 triggers judge them).
 */
async function recordVerdict(
  gate: Gate,
  role: 'qa' | 'reviewer' | 'security',
  verdict: 'approved' | 'changes-requested',
  options: { readonly headSha?: string; readonly createdAt?: string } = {},
): Promise<void> {
  counter += 1;
  const tag = String(counter).padStart(6, '0');
  const runnerId = `01M6YSNJ0000000000RN${tag}`;
  await env.DB.prepare(
    `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, version, enrolled_at)
     VALUES (?1, ?2, 'r', ?3, 'user', '0.1.0', ?4)`,
  )
    .bind(runnerId, OWNER_ACCOUNT_ID, JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'x'.repeat(43) }), AT)
    .run();
  const key = await new RoleKeysRepo(env.DB).register(
    {
      runnerId,
      role,
      publicKeyJwk: { kty: 'OKP', crv: 'Ed25519', x: random(43) },
      thumbprint: random(43),
      at: AT,
    },
    audit('runner.role-key-registered', runnerId),
  );
  if (key.kind !== 'created') {
    throw new Error(`no role key: ${key.kind}`);
  }
  const jobId = `01M6YSNJ0000000000JB${tag}`;
  const tokenHash = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  await env.DB.prepare(
    `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, runner_id, lease_until, token_hash,
       created_at)
     VALUES (?1, ?2, ?3, 'review', ?4, 'owner', 'running', ?5, '2999-01-01T00:00:00.000Z', ?6, ?7)`,
  )
    .bind(jobId, OWNER_ACCOUNT_ID, gate.project.slug, role, runnerId, tokenHash, AT)
    .run();
  const pr = await env.DB.prepare(
    `SELECT id, head_sha FROM pull_requests WHERE project_slug = ?1 AND number = ?2`,
  )
    .bind(gate.project.slug, NUMBER)
    .first<{ id: number; head_sha: string }>();
  const headSha = options.headSha ?? HEAD;
  // The row is recorded on the head it names; a case about an older head moves the head back afterwards.
  await env.DB.prepare(`UPDATE pull_requests SET head_sha = ?2 WHERE id = ?1`).bind(pr?.id, headSha).run();
  const id = `01M6YSNJ0000000000VD${tag}`;
  const outcome = await new VerdictsRepo(env.DB).record(
    {
      id,
      accountId: OWNER_ACCOUNT_ID,
      projectSlug: gate.project.slug,
      pullRequestId: pr?.id ?? 0,
      prNumber: NUMBER,
      headSha,
      role,
      verdict,
      body: 'Checked.',
      bodySha256: 'c'.repeat(64),
      jobId,
      runnerId,
      roleKeyId: key.id,
      payload: '{"v":1}',
      signature: random(86),
      nonce: random(22),
      env: 'team-console:local',
      issuedAt: AT,
      createdAt: options.createdAt ?? AT,
    },
    tokenHash,
    audit('verdict.recorded', id),
  );
  if (outcome !== 'recorded') {
    throw new Error(`no verdict: ${outcome}`);
  }
  await env.DB.prepare(`UPDATE pull_requests SET head_sha = ?2 WHERE id = ?1`)
    .bind(pr?.id, pr?.head_sha)
    .run();
}

async function saveGates(project: SeededProject, gates: Record<string, unknown>): Promise<void> {
  const response = await send(
    'PUT',
    `${P}/${project.slug}/team-config`,
    { config: { schema: TEAM_CONFIG_SCHEMA, gates } },
    { ifMatch: '"0"' },
  );
  if (response.status !== 200) {
    throw new Error(`saving the team config answered ${String(response.status)}: ${await response.text()}`);
  }
}

describe('GET …/prs/:number/gate', () => {
  it('passes with current approvals and green CI, in pr gate’s keys, as the shadow by default', async () => {
    const gate = await gateWorld();
    await recordVerdict(gate, 'qa', 'approved');
    const body = await gateOf(gate);
    expect(Object.keys(body).sort()).toEqual(
      [
        'base',
        'ci',
        'gate_source',
        'head_sha',
        'missing',
        'passed',
        'policy',
        'required',
        'security_reasons',
        'source',
        'verdicts',
        'why',
      ].sort(),
    );
    expect(body).toMatchObject({
      passed: true,
      required: ['QA'],
      missing: [],
      verdicts: { QA: { verdict: 'APPROVED', current: true, at: AT } },
      ci: { state: 'pass' },
      base: 'dev',
      head_sha: HEAD,
      source: 'console',
      gate_source: 'github',
      policy: { configured: true, revision: 0, qa: 'always', reviewer: 'code' },
    });
  });

  it('answers to a member’s and a job’s read too (the matrix row: READ)', async () => {
    const gate = await gateWorld();
    const { response } = await readGate(gate, {}, jobActor('qa'));
    expect(response.status).toBe(200);
  });

  it('takes the policy from the console, never from project.yml on the base branch', async () => {
    const gate = await gateWorld();
    await saveGates(gate.project, {
      qa: 'code',
      reviewer: 'always',
      code_paths: ['apps/**'],
      max_rework_rounds: 2,
    });
    await recordVerdict(gate, 'reviewer', 'approved');
    const body = await gateOf(gate, { projectYml: 'review:\n  qa: always\n  reviewer: never\n' });
    expect(body.required).toEqual(['REVIEW']);
    expect(body.policy).toMatchObject({ revision: 1, qa: 'code', reviewer: 'always', max_rework_rounds: 2 });
    expect(body.passed).toBe(true);
  });

  it('adds the base branch’s security_paths and reads project.yml at the base, not the head', async () => {
    const gate = await gateWorld();
    await recordVerdict(gate, 'qa', 'approved');
    const { github, stub } = pullRequestsGitHub(
      () => gate.headRef,
      repository({ projectYml: 'security_paths:\n  - docs/**\n' }),
    );
    const response = await send('GET', gate.path, undefined, { github });
    const body = (await response.json()) as GateDto;
    expect(body.required).toEqual(['QA', 'SECURITY']);
    expect(body.security_reasons).toEqual(['project security path (docs/**): docs/a.md']);
    expect(body.missing).toEqual(['SECURITY: no verdict']);
    const contents = stub
      .reads()
      .find((call) => call.url.pathname.endsWith('/contents/.product-team/project.yml'));
    expect(contents?.url.searchParams.get('ref')).toBe('dev');
  });

  it('fails closed on a security_paths list it cannot read', async () => {
    const gate = await gateWorld();
    const body = await gateOf(gate, { projectYml: 'security_paths: apps/**\n' });
    expect(body.required).toContain('SECURITY');
    expect(body.security_reasons[0]).toMatch(
      /^project\.yml on the base branch: security_paths must be a list/,
    );
  });

  it('requires SECURITY for a security item and for a pull request linked to no item', async () => {
    const labelled = await gateWorld(['security']);
    expect((await gateOf(labelled)).security_reasons).toEqual(['issue labelled security']);

    const project = await seedTrackerProject();
    await seedPullRequest(project.slug, NUMBER, { headSha: HEAD });
    await env.DB.prepare(
      `UPDATE pull_requests SET head_fork = 0, ci_state = 'success', ci_stale = 0 WHERE project_slug = ?1`,
    )
      .bind(project.slug)
      .run();
    const unlinked: Gate = {
      project,
      key: '',
      headRef: 'feature/x',
      path: `${P}/${project.slug}/prs/7/gate`,
    };
    const body = await gateOf(unlinked);
    expect(body.required).toContain('SECURITY');
    expect(body.security_reasons).toEqual([
      'PR #7 is linked to no item in the console (pr link-pr 7): review required',
    ]);
  });

  it('reads renamed files by their old path too, and takes a longer list than one page for code', async () => {
    const gate = await gateWorld();
    const renamed = await gateOf(gate, {
      files: [
        file('src/moved/helpers.ts', {
          status: 'renamed',
          previous_filename: 'apps/api/src/auth/helpers.ts',
        }),
      ],
    });
    expect(renamed.security_reasons).toEqual(['sensitive path: apps/api/src/auth/helpers.ts']);

    const long = await gateOf(gate, { moreFiles: true });
    expect(long.required).toEqual(['QA', 'REVIEW', 'SECURITY']);
    expect(long.security_reasons).toContain(
      'the console reads only the first 100 changed files: review required',
    );
  });

  it('counts the newest verdict per role on the current head only; changes requested fails', async () => {
    const gate = await gateWorld();
    await recordVerdict(gate, 'qa', 'approved', { headSha: OLD_HEAD });
    expect((await gateOf(gate)).missing).toEqual(['QA: approved an older commit']);

    await recordVerdict(gate, 'qa', 'changes-requested', { createdAt: '2026-12-02T10:05:00.000Z' });
    expect((await gateOf(gate)).missing).toEqual(['QA: changes requested']);

    await recordVerdict(gate, 'qa', 'approved', { createdAt: '2026-12-02T10:10:00.000Z' });
    expect((await gateOf(gate)).passed).toBe(true);
  });

  it('never passes a fork head, or a head the console never judged', async () => {
    const gate = await gateWorld();
    await recordVerdict(gate, 'qa', 'approved');
    await env.DB.prepare(`UPDATE pull_requests SET head_fork = 1 WHERE project_slug = ?1`)
      .bind(gate.project.slug)
      .run();
    expect(await gateOf(gate)).toMatchObject({ passed: false, missing: ['fork head'] });
    await env.DB.prepare(`UPDATE pull_requests SET head_fork = NULL WHERE project_slug = ?1`)
      .bind(gate.project.slug)
      .run();
    const unjudged = await gateOf(gate);
    expect(unjudged.passed).toBe(false);
    expect(unjudged.missing[0]).toMatch(/^head repository unknown/);
  });

  it('reports a head branch that no longer names a linked item', async () => {
    const gate = await gateWorld();
    await recordVerdict(gate, 'qa', 'approved');
    await env.DB.prepare(`UPDATE pull_requests SET head_ref = 'feature/renamed' WHERE project_slug = ?1`)
      .bind(gate.project.slug)
      .run();
    const body = await gateOf(gate);
    expect(body.passed).toBe(false);
    expect(body.missing).toEqual([`head branch feature/renamed names no linked item (${gate.key})`]);
  });

  it('reads CI from the mirror, and from the provider only when the mirror’s is stale or unknown', async () => {
    const gate = await gateWorld();
    await recordVerdict(gate, 'qa', 'approved');
    const fresh = await readGate(gate);
    expect(fresh.stub.reads().filter((call) => call.url.pathname.includes('/check-runs'))).toHaveLength(0);

    await env.DB.prepare(`UPDATE pull_requests SET ci_stale = 1 WHERE project_slug = ?1`)
      .bind(gate.project.slug)
      .run();
    const stale = await readGate(gate, {
      checkRuns: [{ name: 'e2e', status: 'in_progress', conclusion: null }],
    });
    const body = (await stale.response.json()) as GateDto;
    expect(body.ci).toEqual({ state: 'pending' });
    expect(body.missing).toEqual(['CI: pending']);
    expect(stale.stub.reads().filter((call) => call.url.pathname.includes('/check-runs'))).toHaveLength(1);
  });

  it('stays within its budget: 3 provider reads with fresh CI, 4 with stale, and 4 D1 queries', async () => {
    const gate = await gateWorld();
    await recordVerdict(gate, 'qa', 'approved');
    const prepare = vi.spyOn(env.DB, 'prepare');
    try {
      const fresh = await readGate(gate);
      expect(fresh.response.status).toBe(200);
      // The repository by id, project.yml at the base, one page of changed files.
      expect(fresh.stub.reads()).toHaveLength(3);
      const gateQueries = prepare.mock.calls.filter(([sql]) =>
        /FROM pull_requests WHERE project_slug|FROM team_configs|item_events|FROM verdicts v/.test(sql),
      );
      expect(gateQueries).toHaveLength(4);
    } finally {
      prepare.mockRestore();
    }
    await env.DB.prepare(`UPDATE pull_requests SET ci_stale = 1 WHERE project_slug = ?1`)
      .bind(gate.project.slug)
      .run();
    expect((await readGate(gate)).stub.reads()).toHaveLength(4);
  });

  it('answers 404 for a pull request the console does not hold and 409 before the cut-over', async () => {
    const gate = await gateWorld();
    const missing = await send('GET', `${P}/${gate.project.slug}/prs/99/gate`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ type: expect.stringMatching(/\/pull-request-not-found$/) });

    const slug = await seedGitHubProject();
    const early = await send('GET', `${P}/${slug}/prs/7/gate`);
    expect(early.status).toBe(409);
    expect(await early.json()).toMatchObject({ type: expect.stringMatching(/\/tracker-not-cut-over$/) });
  });
});

describe('PUT …/gate-source', () => {
  async function auditRows(slug: string): Promise<{ details: string }[]> {
    const { results } = await env.DB.prepare(
      `SELECT details FROM audit_events WHERE kind = 'project.gate-source-changed' AND target = ?1`,
    )
      .bind(slug)
      .all<{ details: string }>();
    return results;
  }

  it('lets the owner switch it with one audit row of enums only; the gate then reports it', async () => {
    const gate = await gateWorld();
    const response = await send('PUT', `${P}/${gate.project.slug}/gate-source`, { gateSource: 'console' });
    expect(response.status).toBe(200);
    expect((await response.json()) as GateSourceDto).toEqual({ gateSource: 'console' });
    expect((await auditRows(gate.project.slug)).map((row) => JSON.parse(row.details) as unknown)).toEqual([
      { from: 'github', to: 'console' },
    ]);
    expect((await gateOf(gate)).gate_source).toBe('console');

    const repeat = await send('PUT', `${P}/${gate.project.slug}/gate-source`, { gateSource: 'console' });
    expect(repeat.status).toBe(200);
    expect(await auditRows(gate.project.slug)).toHaveLength(1);
  });

  it('refuses another value with 422 naming the field, writing nothing', async () => {
    const gate = await gateWorld();
    const response = await send('PUT', `${P}/${gate.project.slug}/gate-source`, { gateSource: 'both' });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      type: expect.stringMatching(/\/gate-source-invalid$/),
      field: 'gateSource',
    });
    expect(await auditRows(gate.project.slug)).toHaveLength(0);
  });

  it('refuses a job (members: the matrix spec)', async () => {
    const gate = await gateWorld();
    const response = await send(
      'PUT',
      `${P}/${gate.project.slug}/gate-source`,
      { gateSource: 'console' },
      { job: jobActor('orchestrator') },
    );
    expect(response.status).toBe(403);
    expect(await auditRows(gate.project.slug)).toHaveLength(0);
  });
});
