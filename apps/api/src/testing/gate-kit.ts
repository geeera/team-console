import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID, TEAM_CONFIG_SCHEMA, type GateDto } from '@shared/contracts';
import { RoleKeysRepo, VerdictsRepo, type NewAuditEvent } from '@worker/db';
import { json, type GitHubCall } from './github-kit';
import {
  jobActor,
  pullRequestsGitHub,
  seedItem,
  seedPrLink,
  seedPullRequest,
  seedTrackerProject,
  send,
  type ScriptedRead,
  type SeededProject,
} from './tracker-kit';

/** Test-only kit for the console's merge gate (#1103, #1567): a judged pull request, its verdicts and a scripted GitHub. */

export const P = '/api/v1/projects';
export const NUMBER = 7;
export const HEAD = 'c'.repeat(40);
export const OLD_HEAD = 'd'.repeat(40);
export const AT = '2026-12-02T10:00:00.000Z';

export interface Gate {
  readonly project: SeededProject;
  readonly key: string;
  readonly headRef: string;
  readonly path: string;
}

/** A cut-over project with PR 7 open on `HEAD`, linked to one item and named by its branch, CI green, no fork. */
export async function gateWorld(labels: readonly string[] = []): Promise<Gate> {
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

export interface Repository {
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

export const file = (filename: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  filename,
  status: 'modified',
  additions: 1,
  deletions: 0,
  ...extra,
});

/** The scripted repository: contents, the changed files and the head's check runs; the rest is `pullRequestsGitHub`'s. */
export function repository(world: Repository = {}): ScriptedRead {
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

export async function readGate(gate: Gate, world: Repository = {}, as?: ReturnType<typeof jobActor>) {
  const { github, stub } = pullRequestsGitHub(() => gate.headRef, repository(world));
  const response = await send('GET', gate.path, undefined, {
    github,
    ...(as === undefined ? {} : { job: as }),
  });
  return { response, stub };
}

export async function gateOf(gate: Gate, world: Repository = {}): Promise<GateDto> {
  const { response } = await readGate(gate, world);
  expect(response.status).toBe(200);
  return (await response.json()) as GateDto;
}

let counter = 0;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
export const random = (length: number): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(length)), (byte) => ALPHABET.charAt(byte % 64)).join('');
export const audit = (kind: NewAuditEvent['kind'], target: string): NewAuditEvent => ({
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
export async function recordVerdict(
  gate: Gate,
  role: 'qa' | 'reviewer' | 'security',
  verdict: 'approved' | 'changes-requested',
  options: {
    readonly headSha?: string;
    readonly baseRef?: string;
    readonly createdAt?: string;
    /** Who asked for the review; a run unless a case is about the owner's second look. */
    readonly askedBy?: 'run' | 'owner';
    /** When the review was asked for; with its verdict unless told. */
    readonly askedAt?: string;
  } = {},
): Promise<string> {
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
      options.askedAt ?? options.createdAt ?? AT,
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
  return id;
}

export async function saveGates(project: SeededProject, gates: Record<string, unknown>): Promise<void> {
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
