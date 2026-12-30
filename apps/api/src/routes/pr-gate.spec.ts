import { env } from 'cloudflare:test';
import {
  OWNER_ACCOUNT_ID,
  TEAM_CONFIG_SCHEMA,
  type GateDto,
  type GateSourceDto,
  type GateSourceStatusDto,
  type VerdictListDto,
} from '@shared/contracts';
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
  slugOf,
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
  /** The pull request as GitHub has it now; absent: open on `HEAD`, its mergeability not computed yet. */
  readonly pull?: {
    readonly mergeable?: boolean | null;
    readonly sha?: string;
    readonly base?: string;
    readonly status?: number;
  };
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
    if (path.endsWith(`/commits/${HEAD}/statuses`)) {
      return json(200, []);
    }
    if (path.endsWith(`/commits/${HEAD}/check-suites`)) {
      return json(200, { total_count: 0, check_suites: [] });
    }
    if (path.endsWith(`/pulls/${String(NUMBER)}`)) {
      const { mergeable = null, sha = HEAD, base = 'dev', status = 200 } = world.pull ?? {};
      const fullName = path.split('/').slice(2, 4).join('/');
      return status === 200
        ? json(200, {
            id: 50_007,
            number: NUMBER,
            title: 'PR 7',
            state: 'open',
            draft: false,
            head: { ref: 'feature/x', sha, repo: { id: 1, full_name: fullName } },
            base: { ref: base },
            user: { login: 'team-console-team' },
            merged_at: null,
            updated_at: '2026-11-12T10:00:00Z',
            created_at: '2026-11-12T09:00:00Z',
            body: '',
            labels: [],
            mergeable,
          })
        : json(status, { message: 'x' });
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
  options: {
    readonly headSha?: string;
    readonly baseRef?: string;
    readonly createdAt?: string;
    /** Who asked for the review; a run unless a case is about the owner's second look. */
    readonly askedBy?: 'run' | 'owner';
  } = {},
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
     VALUES (?1, ?2, ?3, 'review', ?4, ?8, 'running', ?5, '2999-01-01T00:00:00.000Z', ?6, ?7)`,
  )
    .bind(
      jobId,
      OWNER_ACCOUNT_ID,
      gate.project.slug,
      role,
      runnerId,
      tokenHash,
      AT,
      options.askedBy === 'owner' ? 'owner' : 'job:step',
    )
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
      baseRef: options.baseRef ?? 'dev',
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
        // #1556: additive, the same values on both trackers' answers.
        'mergeable',
        'draft',
        'judged_at',
        'base_sha',
        'missing_codes',
        'security_codes',
        'merge_blockers',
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
      // Not computed by GitHub yet; a draft does not block here.
      mergeable: 'unknown',
      draft: false,
      base_sha: null,
      missing_codes: [],
      security_codes: [],
      merge_blockers: ['off'],
    });
    expect(Number.isNaN(Date.parse(body.judged_at))).toBe(false);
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

  it('counts the verdict in force per role on the current head only; changes requested fails', async () => {
    const gate = await gateWorld();
    await recordVerdict(gate, 'qa', 'approved', { headSha: OLD_HEAD });
    expect((await gateOf(gate)).missing).toEqual(['QA: approved an older commit']);

    await recordVerdict(gate, 'qa', 'changes-requested', { createdAt: '2026-12-02T10:05:00.000Z' });
    expect((await gateOf(gate)).missing).toEqual(['QA: changes requested']);

    await recordVerdict(gate, 'qa', 'approved', { createdAt: '2026-12-02T10:10:00.000Z' });
    expect((await gateOf(gate)).missing).toEqual(['QA: changes requested']);

    await recordVerdict(gate, 'qa', 'approved', { createdAt: '2026-12-02T10:15:00.000Z', askedBy: 'owner' });
    expect((await gateOf(gate)).passed).toBe(true);

    await recordVerdict(gate, 'qa', 'changes-requested', { createdAt: '2026-12-02T10:20:00.000Z' });
    expect((await gateOf(gate)).missing).toEqual(['QA: changes requested']);
  });

  it('keeps changes requested in force on its commit whatever the base, and lifts it with a new commit', async () => {
    const gate = await gateWorld();
    await recordVerdict(gate, 'qa', 'changes-requested');
    const set = (column: 'base_ref' | 'head_sha', value: string) =>
      env.DB.prepare(`UPDATE pull_requests SET ${column} = ?2 WHERE project_slug = ?1`)
        .bind(gate.project.slug, value)
        .run();
    await set('base_ref', 'main');
    await recordVerdict(gate, 'qa', 'approved', { baseRef: 'main', createdAt: '2026-12-02T10:05:00.000Z' });
    const retargeted = await gateOf(gate);
    expect(retargeted.missing).toEqual(['QA: changes requested']);
    expect(retargeted.verdicts.QA).toMatchObject({ verdict: 'CHANGES REQUESTED', current: true, at: AT });

    await set('head_sha', OLD_HEAD);
    await recordVerdict(gate, 'qa', 'approved', {
      headSha: OLD_HEAD,
      baseRef: 'main',
      createdAt: '2026-12-02T10:10:00.000Z',
    });
    expect((await gateOf(gate)).verdicts.QA).toMatchObject({ verdict: 'APPROVED', current: true });

    // Pushed back to the refused commit: its answer is there again.
    await set('head_sha', HEAD);
    expect((await gateOf(gate)).missing).toEqual(['QA: changes requested']);
  });

  it('lifts changes requested only for the role and by a later verdict', async () => {
    const gate = await gateWorld();
    await recordVerdict(gate, 'reviewer', 'approved', {
      askedBy: 'owner',
      createdAt: '2026-12-02T10:09:00.000Z',
    });
    await recordVerdict(gate, 'qa', 'approved', { askedBy: 'owner' });
    await recordVerdict(gate, 'qa', 'changes-requested', { createdAt: '2026-12-02T10:05:00.000Z' });
    await recordVerdict(gate, 'qa', 'approved', { createdAt: '2026-12-02T10:10:00.000Z' });
    expect((await gateOf(gate)).missing).toEqual(['QA: changes requested']);
  });

  it('counts no verdict given for another base, or recorded before verdicts named one', async () => {
    const gate = await gateWorld();
    await recordVerdict(gate, 'qa', 'approved');
    expect((await gateOf(gate)).passed).toBe(true);
    const retarget = (base: string | null) =>
      env.DB.prepare(`UPDATE pull_requests SET base_ref = ?2 WHERE project_slug = ?1`)
        .bind(gate.project.slug, base)
        .run();
    await retarget('main');
    const moved = await gateOf(gate);
    expect(moved.passed).toBe(false);
    expect(moved.verdicts.QA).toMatchObject({ verdict: 'APPROVED', current: false });
    const listed = await send('GET', `${P}/${gate.project.slug}/prs/${String(NUMBER)}/verdicts`);
    expect(((await listed.json()) as VerdictListDto).verdicts.map((row) => row.current)).toEqual([false]);
    await retarget('dev');
    expect((await gateOf(gate)).passed).toBe(true);

    const OLD_JOB = '01M6YSNJ0000000000JB900001';
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, created_at, finished_at)
         VALUES (?1, ?2, ?3, 'review', 'qa', 'owner', 'finished', ?4, ?4)`,
      ).bind(OLD_JOB, OWNER_ACCOUNT_ID, gate.project.slug, AT),
      env.DB.prepare(
        `INSERT INTO verdicts (id, account_id, project_slug, pull_request_id, pr_number, head_sha, role, verdict, body,
           body_sha256, job_id, runner_id, role_key_id, payload, signature, nonce, env, issued_at, created_at)
         SELECT ?2, account_id, project_slug, pull_request_id, pr_number, head_sha, role, verdict, body, body_sha256, ?2,
           runner_id, role_key_id, payload, signature, ?3, env, issued_at, '2026-12-02T23:00:00.000Z'
         FROM verdicts WHERE project_slug = ?1`,
      ).bind(gate.project.slug, OLD_JOB, 'o'.repeat(22)),
    ]);
    const old = await gateOf(gate);
    expect(old.verdicts.QA).toMatchObject({ at: '2026-12-02T23:00:00.000Z', current: false });
    expect(old.passed).toBe(false);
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
    expect(body.ci).toEqual({ state: 'pending', failing: [], pending: ['e2e'] });
    expect(body.missing).toEqual(['CI: pending']);
    // The state, then the names.
    expect(stale.stub.reads().filter((call) => call.url.pathname.includes('/check-runs'))).toHaveLength(2);
  });

  it('names the failing and pending checks when CI has not passed, never deciding by them', async () => {
    const gate = await gateWorld();
    await recordVerdict(gate, 'qa', 'approved');
    await env.DB.prepare(`UPDATE pull_requests SET ci_state = 'failure' WHERE project_slug = ?1`)
      .bind(gate.project.slug)
      .run();
    const red = await gateOf(gate, {
      checkRuns: [
        { name: 'lint\n  and more', status: 'completed', conclusion: 'failure' },
        { name: 'e2e', status: 'queued', conclusion: null },
        { name: 'unit', status: 'completed', conclusion: 'success' },
      ],
    });
    expect(red.ci).toEqual({ state: 'fail', failing: ['lint and more'], pending: ['e2e'] });

    const rerun = await gateOf(gate, {
      checkRuns: [{ name: 'lint', status: 'completed', conclusion: 'success' }],
    });
    expect(rerun.ci).toEqual({ state: 'fail', failing: [], pending: [] });
    expect(rerun.passed).toBe(false);
  });

  it('answers the state without names when the checks cannot be read', async () => {
    const gate = await gateWorld();
    await env.DB.prepare(`UPDATE pull_requests SET ci_state = 'failure' WHERE project_slug = ?1`)
      .bind(gate.project.slug)
      .run();
    const { github } = pullRequestsGitHub(
      () => gate.headRef,
      (call) =>
        call.url.pathname.endsWith('/check-runs') ? json(404, { message: 'x' }) : repository()(call),
    );
    const response = await send('GET', gate.path, undefined, { github });
    expect(response.status).toBe(200);
    expect(((await response.json()) as GateDto).ci).toEqual({ state: 'fail' });
  });

  it('says whether the judged head conflicts with its base, and leaves the judgement as it is', async () => {
    const gate = await gateWorld();
    await recordVerdict(gate, 'qa', 'approved');
    const mergeableWith = async (pull: NonNullable<Repository['pull']>) =>
      (await gateOf(gate, { pull })).mergeable;
    const conflicting = await gateOf(gate, { pull: { mergeable: false } });
    expect(conflicting).toMatchObject({ mergeable: 'conflict', passed: true, missing: [] });
    expect(await mergeableWith({ mergeable: true })).toBe('clean');
    expect(await mergeableWith({ mergeable: null })).toBe('unknown');
    // Another head or base than the judged one, or a failed read, says nothing about this answer.
    expect(await mergeableWith({ mergeable: false, sha: OLD_HEAD })).toBe('unknown');
    expect(await mergeableWith({ mergeable: true, base: 'main' })).toBe('unknown');
    expect(await mergeableWith({ status: 404 })).toBe('unknown');
    expect(await mergeableWith({ status: 422 })).toBe('unknown');
  });

  it('reads no mergeability of a pull request that is not open', async () => {
    const gate = await gateWorld();
    await env.DB.prepare(`UPDATE pull_requests SET state = 'closed' WHERE project_slug = ?1`)
      .bind(gate.project.slug)
      .run();
    const { response, stub } = await readGate(gate, { pull: { mergeable: true } });
    expect(((await response.json()) as GateDto).mergeable).toBe('unknown');
    expect(stub.reads().some((call) => call.url.pathname.endsWith(`/pulls/${String(NUMBER)}`))).toBe(false);
  });

  it('stays within its budget: 4 provider reads with fresh passed CI, 8 with stale, and 4 D1 queries', async () => {
    const gate = await gateWorld();
    await recordVerdict(gate, 'qa', 'approved');
    const prepare = vi.spyOn(env.DB, 'prepare');
    try {
      const fresh = await readGate(gate);
      expect(fresh.response.status).toBe(200);
      // The repository by id, project.yml at the base, one page of changed files, the pull request.
      expect(fresh.stub.reads()).toHaveLength(4);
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
    // And CI once, then the names: check runs, statuses, suites.
    expect((await readGate(gate)).stub.reads()).toHaveLength(8);
  });

  it('answers 404 for a pull request the console does not hold and 409 before the cut-over', async () => {
    const gate = await gateWorld();
    const missing = await send('GET', `${P}/${gate.project.slug}/prs/99/gate`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ type: expect.stringMatching(/\/pull-request-not-found$/) });

    // #1556: a job still gets the 409 (an account person gets the GitHub-era judgement, github-judgement.spec.ts).
    const slug = await seedGitHubProject();
    const early = await send('GET', `${P}/${slug}/prs/7/gate`, undefined, { job: jobActor('qa') });
    expect(early.status).toBe(409);
    expect(await early.json()).toMatchObject({ type: expect.stringMatching(/\/tracker-not-cut-over$/) });
  });
});

let jobCounter = 0;

/** One `gate-shadow` notice on a job of `kind` (the plugin's `pr gate` posts it from an `orchestrate` step). */
async function shadowNotice(
  project: SeededProject,
  payload: Record<string, unknown>,
  at: string,
  kind = 'orchestrate',
): Promise<void> {
  jobCounter += 1;
  const jobId = `01M6YSNJ0000000000SH${String(jobCounter).padStart(6, '0')}`;
  await env.DB.prepare(
    `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, 'owner', 'finished', ?6)`,
  )
    .bind(jobId, OWNER_ACCOUNT_ID, project.slug, kind, kind === 'orchestrate' ? 'orchestrator' : 'dev', at)
    .run();
  await env.DB.prepare(
    `INSERT INTO job_events (job_id, seq, at, level, kind, payload) VALUES (?1, 1, ?2, 'info', 'notice', ?3)`,
  )
    .bind(jobId, at, JSON.stringify(payload))
    .run();
}

let runnerCounter = 0;

// Runners belong to the account, not a project, and this file's D1 is not reset per case: start each case with none
// live, so readiness is only what the case seeds.
beforeEach(async () => {
  await env.DB.prepare(`UPDATE runners SET revoked_at = ?1 WHERE revoked_at IS NULL`).bind(AT).run();
});

/** An enrolled runner serving every project of the account, with a live key for each role in `roles`. */
async function seedRunner(name: string, roles: readonly ('qa' | 'reviewer' | 'security')[]): Promise<string> {
  runnerCounter += 1;
  const id = `01M6YSNJ0000000000RG${String(runnerCounter).padStart(6, '0')}`;
  await env.DB.prepare(
    `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, version, enrolled_at, project_scope)
     VALUES (?1, ?2, ?3, ?4, 'user', '0.1.0', ?5, 'all')`,
  )
    .bind(id, OWNER_ACCOUNT_ID, name, JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'x'.repeat(43) }), AT)
    .run();
  for (const role of roles) {
    const key = await new RoleKeysRepo(env.DB).register(
      {
        runnerId: id,
        role,
        publicKeyJwk: { kty: 'OKP', crv: 'Ed25519', x: random(43) },
        thumbprint: random(43),
        at: AT,
      },
      audit('runner.role-key-registered', id),
    );
    if (key.kind !== 'created') {
      throw new Error(`no role key: ${key.kind}`);
    }
  }
  return id;
}

const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();

/** Ten merged pull requests an `orchestrate` step compared alike, the first 9.5 days ago: the D1 window is met. */
async function seedMetWindow(project: SeededProject): Promise<void> {
  for (let pr = 101; pr <= 110; pr += 1) {
    await seedPullRequest(project.slug, pr, { state: 'merged' });
    await shadowNotice(project, { gate_shadow: 'agree', keys: [], pr }, daysAgo(9.5 - (pr - 101) * 0.5));
  }
}

describe('PUT …/gate-source', () => {
  async function auditRows(slug: string): Promise<{ details: string }[]> {
    const { results } = await env.DB.prepare(
      `SELECT details FROM audit_events WHERE kind = 'project.gate-source-changed' AND target = ?1`,
    )
      .bind(slug)
      .all<{ details: string }>();
    return results;
  }

  const put = (project: SeededProject, gateSource: unknown, options = {}): Promise<Response> =>
    send('PUT', `${P}/${project.slug}/gate-source`, { gateSource }, options);

  async function storedSource(project: SeededProject): Promise<string | undefined> {
    const row = await env.DB.prepare(`SELECT gate_source FROM projects WHERE slug = ?1`)
      .bind(project.slug)
      .first<{ gate_source: string }>();
    return row?.gate_source;
  }

  async function expectHeld(
    response: Response,
    blockers: readonly string[],
  ): Promise<Record<string, unknown>> {
    expect(response.status).toBe(409);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ type: expect.stringMatching(/\/gate-source-held$/), blockers });
    return body;
  }

  /** Every admitted runner keyed for every review role and the D1 window met. */
  async function readyWorld(): Promise<Gate> {
    const gate = await gateWorld();
    await seedRunner('mac-mini', ['qa', 'reviewer', 'security']);
    await seedMetWindow(gate.project);
    return gate;
  }

  it('lets the owner switch to the console once ready, with one audit row of enums only; the gate reports it', async () => {
    const gate = await readyWorld();
    const response = await put(gate.project, 'console');
    expect(response.status).toBe(200);
    expect((await response.json()) as GateSourceDto).toEqual({ gateSource: 'console' });
    expect((await auditRows(gate.project.slug)).map((row) => JSON.parse(row.details) as unknown)).toEqual([
      { from: 'github', to: 'console' },
    ]);
    expect((await gateOf(gate)).gate_source).toBe('console');

    const repeat = await put(gate.project, 'console');
    expect(repeat.status).toBe(200);
    expect(await auditRows(gate.project.slug)).toHaveLength(1);
  });

  it('holds the switch to the console with no runner and no window, writing and auditing nothing', async () => {
    const gate = await gateWorld();
    const body = await expectHeld(await put(gate.project, 'console'), ['no-runner', 'shadow-window']);
    expect(body).toMatchObject({ status: 409, mergedPrs: 0, days: 0 });
    expect(await storedSource(gate.project)).toBe('github');
    expect(await auditRows(gate.project.slug)).toHaveLength(0);
  });

  it('holds it while an admitted runner lacks a review key, the window met', async () => {
    const gate = await gateWorld();
    await seedRunner('mac-mini', ['qa', 'reviewer', 'security']);
    await seedRunner('linux-box', ['qa']);
    await seedMetWindow(gate.project);
    await expectHeld(await put(gate.project, 'console'), ['role-keys']);
    expect(await storedSource(gate.project)).toBe('github');
    expect(await auditRows(gate.project.slug)).toHaveLength(0);
  });

  it('holds it while the window is short of 10 merged pull requests, the runners ready', async () => {
    const gate = await gateWorld();
    await seedRunner('mac-mini', ['qa', 'reviewer', 'security']);
    for (let pr = 101; pr <= 109; pr += 1) {
      await seedPullRequest(gate.project.slug, pr, { state: 'merged' });
      await shadowNotice(gate.project, { gate_shadow: 'agree', keys: [], pr }, daysAgo(9));
    }
    const body = await expectHeld(await put(gate.project, 'console'), ['shadow-window']);
    expect(body).toMatchObject({ mergedPrs: 9, days: 9 });
    expect(await auditRows(gate.project.slug)).toHaveLength(0);
  });

  it('holds it while the window is short of 7 days, the runners ready', async () => {
    const gate = await gateWorld();
    await seedRunner('mac-mini', ['qa', 'reviewer', 'security']);
    for (let pr = 101; pr <= 112; pr += 1) {
      await seedPullRequest(gate.project.slug, pr, { state: 'merged' });
      await shadowNotice(gate.project, { gate_shadow: 'agree', keys: [], pr }, daysAgo(6.5));
    }
    const body = await expectHeld(await put(gate.project, 'console'), ['shadow-window']);
    expect(body).toMatchObject({ mergedPrs: 12, days: 6 });
  });

  it('holds it after a mismatch restarted the window', async () => {
    const gate = await readyWorld();
    await shadowNotice(gate.project, { gate_shadow: 'mismatch', keys: ['verdicts'], pr: 110 }, daysAgo(0.5));
    await expectHeld(await put(gate.project, 'console'), ['shadow-window']);
  });

  it('counts a GitHub Actions dispatch as ready, so only the window holds it', async () => {
    const gate = await gateWorld();
    await env.DB.prepare(`UPDATE projects SET dispatch = 'actions' WHERE slug = ?1`)
      .bind(gate.project.slug)
      .run();
    await expectHeld(await put(gate.project, 'console'), ['shadow-window']);
    await seedMetWindow(gate.project);
    expect((await put(gate.project, 'console')).status).toBe(200);
  });

  it('always lets the owner switch back to GitHub, audited, however unready the project is', async () => {
    const gate = await readyWorld();
    expect((await put(gate.project, 'console')).status).toBe(200);
    await env.DB.prepare(`UPDATE role_keys SET revoked_at = ?1 WHERE revoked_at IS NULL`).bind(AT).run();
    await shadowNotice(gate.project, { gate_shadow: 'mismatch', keys: ['verdicts'], pr: 110 }, daysAgo(0.5));

    const back = await put(gate.project, 'github');
    expect(back.status).toBe(200);
    expect((await back.json()) as GateSourceDto).toEqual({ gateSource: 'github' });
    expect((await auditRows(gate.project.slug)).map((row) => JSON.parse(row.details) as unknown)).toEqual([
      { from: 'github', to: 'console' },
      { from: 'console', to: 'github' },
    ]);
    // A project that has never been ready may say `github` again too: a no-op, nothing audited.
    const fresh = await gateWorld();
    expect((await put(fresh.project, 'github')).status).toBe(200);
    expect(await auditRows(fresh.project.slug)).toHaveLength(0);
  });

  it('answers a repeat of `console` on a console project without judging it again', async () => {
    const gate = await readyWorld();
    expect((await put(gate.project, 'console')).status).toBe(200);
    await env.DB.prepare(`UPDATE role_keys SET revoked_at = ?1 WHERE revoked_at IS NULL`).bind(AT).run();
    expect((await put(gate.project, 'console')).status).toBe(200);
    expect(await storedSource(gate.project)).toBe('console');
    expect(await auditRows(gate.project.slug)).toHaveLength(1);
  });

  it('refuses another value with 422 naming the field, writing nothing', async () => {
    const gate = await gateWorld();
    const response = await put(gate.project, 'both');
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      type: expect.stringMatching(/\/gate-source-invalid$/),
      field: 'gateSource',
    });
    expect(await auditRows(gate.project.slug)).toHaveLength(0);
  });

  it('refuses a job before judging anything, on a ready project too (members: the matrix spec)', async () => {
    const gate = await readyWorld();
    for (const gateSource of ['console', 'github']) {
      const response = await put(gate.project, gateSource, { job: jobActor('orchestrator') });
      expect(response.status).toBe(403);
      expect(await slugOf(response)).toBe('owner-only');
    }
    expect(await storedSource(gate.project)).toBe('github');
    expect(await auditRows(gate.project.slug)).toHaveLength(0);
  });
});

describe('GET …/prs/:number/verdicts', () => {
  it('lists every verdict row newest first, with the pull request’s head now, for the owner', async () => {
    const gate = await gateWorld();
    await recordVerdict(gate, 'qa', 'changes-requested', {
      headSha: OLD_HEAD,
      createdAt: '2026-12-02T09:00:00.000Z',
    });
    await recordVerdict(gate, 'qa', 'approved', { createdAt: '2026-12-02T11:00:00.000Z' });
    const response = await send('GET', `${P}/${gate.project.slug}/prs/${String(NUMBER)}/verdicts`);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = (await response.json()) as VerdictListDto;
    expect(body.number).toBe(NUMBER);
    expect(body.headSha).toBe(HEAD);
    expect(body.verdicts.map((row) => [row.role, row.verdict, row.headSha, row.current])).toEqual([
      ['qa', 'approved', HEAD, true],
      ['qa', 'changes-requested', OLD_HEAD, false],
    ]);
    expect(body.verdicts[0]?.body).toBe('Checked.');
    expect(body.shadow).toBeNull();
  });

  it('answers an empty list for a pull request with no verdict, and 404 for one the console does not hold', async () => {
    const gate = await gateWorld();
    const empty = await send('GET', `${P}/${gate.project.slug}/prs/${String(NUMBER)}/verdicts`);
    expect(((await empty.json()) as VerdictListDto).verdicts).toEqual([]);
    const missing = await send('GET', `${P}/${gate.project.slug}/prs/404/verdicts`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ type: expect.stringMatching(/\/pull-request-not-found$/) });
  });

  it('names the newest shadow compare of this pull request an orchestrate step reported', async () => {
    const gate = await gateWorld();
    await shadowNotice(
      gate.project,
      { gate_shadow: 'agree', keys: [], pr: NUMBER },
      '2026-12-02T09:00:00.000Z',
    );
    await shadowNotice(
      gate.project,
      { gate_shadow: 'mismatch', keys: ['verdicts'], pr: NUMBER },
      '2026-12-02T10:00:00.000Z',
    );
    await shadowNotice(
      gate.project,
      { gate_shadow: 'agree', keys: [], pr: NUMBER + 1 },
      '2026-12-02T11:00:00.000Z',
    );
    await shadowNotice(
      gate.project,
      { gate_shadow: 'agree', keys: [], pr: NUMBER },
      '2026-12-02T12:00:00.000Z',
      'task',
    );
    const response = await send('GET', `${P}/${gate.project.slug}/prs/${String(NUMBER)}/verdicts`);
    expect(((await response.json()) as VerdictListDto).shadow).toEqual({
      agree: false,
      keys: ['verdicts'],
      at: '2026-12-02T10:00:00.000Z',
    });
  });

  it('refuses every job, a reviewer included: no job reads another role’s text', async () => {
    const gate = await gateWorld();
    const response = await send(
      'GET',
      `${P}/${gate.project.slug}/prs/${String(NUMBER)}/verdicts`,
      undefined,
      {
        job: jobActor('reviewer'),
      },
    );
    expect(response.status).toBe(403);
  });
});

describe('GET …/gate-source', () => {
  async function statusOf(project: SeededProject): Promise<GateSourceStatusDto> {
    const response = await send('GET', `${P}/${project.slug}/gate-source`);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = (await response.json()) as GateSourceStatusDto;
    return body;
  }

  it('is not ready with no runner and no shadow evidence', async () => {
    const project = await seedTrackerProject();
    const status = await statusOf(project);
    expect(status).toEqual({
      gateSource: 'github',
      readiness: { ready: false, runners: [] },
      shadow: { since: null, mergedPrs: 0, days: 0, lastMismatch: null, met: false },
    });
  });

  it('names the review roles each admitted runner holds no live key for', async () => {
    const project = await seedTrackerProject();
    const ready = await seedRunner('mac-mini', ['qa', 'reviewer', 'security']);
    const partial = await seedRunner('linux-box', ['qa']);
    const { readiness } = await statusOf(project);
    expect(readiness.ready).toBe(false);
    expect(readiness.runners).toEqual([
      { kind: 'runner', id: partial, name: 'linux-box', missingRoles: ['reviewer', 'security'] },
      { kind: 'runner', id: ready, name: 'mac-mini', missingRoles: [] },
    ]);
  });

  it('judges only the runners the placement admits: a pinned runner with every key is ready', async () => {
    const project = await seedTrackerProject();
    const ready = await seedRunner('mac-mini', ['qa', 'reviewer', 'security']);
    await seedRunner('linux-box', []);
    await env.DB.prepare(`UPDATE projects SET runner_policy = ?2 WHERE slug = ?1`)
      .bind(project.slug, JSON.stringify({ mode: 'pinned', runner: ready }))
      .run();
    const { readiness } = await statusOf(project);
    expect(readiness).toEqual({
      ready: true,
      runners: [{ kind: 'runner', id: ready, name: 'mac-mini', missingRoles: [] }],
    });
  });

  it('counts a GitHub Actions dispatch as ready (D3: a key per job)', async () => {
    const project = await seedTrackerProject();
    await env.DB.prepare(`UPDATE projects SET dispatch = 'actions' WHERE slug = ?1`).bind(project.slug).run();
    const { readiness } = await statusOf(project);
    expect(readiness).toEqual({
      ready: true,
      runners: [{ kind: 'actions', id: null, name: null, missingRoles: [] }],
    });
  });

  it('meets the D1 window with 10 merged pull requests compared alike over 7 days', async () => {
    const project = await seedTrackerProject();
    const first = daysAgo(9.5);
    for (let pr = 1; pr <= 10; pr += 1) {
      await seedPullRequest(project.slug, pr, { state: 'merged' });
      await shadowNotice(
        project,
        { gate_shadow: 'agree', keys: [], pr },
        pr === 1 ? first : daysAgo(10 - pr * 0.5),
      );
    }
    const { shadow } = await statusOf(project);
    expect(shadow).toEqual({ since: first, mergedPrs: 10, days: 9, lastMismatch: null, met: true });
  });

  it('restarts the window at a mismatch, and ignores open pull requests and other jobs’ notices', async () => {
    const project = await seedTrackerProject();
    await seedPullRequest(project.slug, 1, { state: 'merged' });
    await seedPullRequest(project.slug, 2, { state: 'merged' });
    await seedPullRequest(project.slug, 3, { state: 'open' });
    await shadowNotice(project, { gate_shadow: 'agree', keys: [], pr: 1 }, daysAgo(20));
    const mismatchAt = daysAgo(8);
    await shadowNotice(
      project,
      { gate_shadow: 'mismatch', keys: ['verdicts', 'BAD KEY'], pr: 1 },
      mismatchAt,
    );
    await shadowNotice(project, { gate_shadow: 'agree', keys: [], pr: 2 }, daysAgo(3));
    await shadowNotice(project, { gate_shadow: 'agree', keys: [], pr: 3 }, daysAgo(2));
    // A developer job cannot fill the window with its own agreements.
    for (let pr = 4; pr <= 20; pr += 1) {
      await seedPullRequest(project.slug, pr, { state: 'merged' });
      await shadowNotice(project, { gate_shadow: 'agree', keys: [], pr }, daysAgo(1), 'task');
    }
    const { shadow } = await statusOf(project);
    expect(shadow.mergedPrs).toBe(1);
    expect(shadow.days).toBe(3);
    expect(shadow.met).toBe(false);
    expect(shadow.lastMismatch).toEqual({ pr: 1, at: mismatchAt, keys: ['verdicts'] });
  });

  it('refuses a member and a job (the matrix spec has every role)', async () => {
    const project = await seedTrackerProject();
    const response = await send('GET', `${P}/${project.slug}/gate-source`, undefined, {
      job: jobActor('orchestrator'),
    });
    expect(response.status).toBe(403);
  });
});
