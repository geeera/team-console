import { env } from 'cloudflare:test';
import { JOB_COST_METRIC_KEYS } from '@shared/contracts';
import {
  seedAccountProject,
  seedMembership,
  seedSession,
  seedSessionUser,
  seedUser,
  sendAsSession,
  type SessionUser,
} from '../testing/session-kit';
import { jobResultWithoutCost } from './jobs';

// #1407: what a job cost is the account owner's (ADR 0013, as `GET …/cost`); no job DTO a member reads carries it.

const RUN = '01M6YSNJ00000000000000RRC7';
const METRICS = {
  exitCode: 0,
  total_cost_usd: 0.07,
  costUsd: 0.07,
  turns: 3,
  next: 'review',
  modelUsage: [{ model: 'claude-opus-5-5', usd: 0.4, tokens: {} }],
};

let seeded = 0;

async function seedJob(
  accountId: string,
  slug: string,
  job: { kind: string; role: string; payload: Record<string, unknown>; parentJobId?: string },
): Promise<string> {
  seeded += 1;
  const id = `01M6YSNJ0000000000JC${String(seeded).padStart(6, '0')}`;
  const at = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, payload, created_at, started_at,
       finished_at, result, parent_job_id)
     VALUES (?1, ?2, ?3, ?4, ?5, 'owner', 'finished', ?6, ?7, ?7, ?7, ?8, ?9)`,
  )
    .bind(
      id,
      accountId,
      slug,
      job.kind,
      job.role,
      JSON.stringify(job.payload),
      at,
      JSON.stringify({ summary: 'done', metrics: METRICS }),
      job.parentJobId ?? null,
    )
    .run();
  return id;
}

/** Every object key anywhere in the body, so a cost key nested in any DTO is found. */
function keysOf(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    value.forEach((entry) => keysOf(entry, into));
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      into.add(key);
      keysOf(entry, into);
    }
  }
  return into;
}

interface Fixture {
  readonly owner: SessionUser;
  readonly member: Pick<SessionUser, 'cookie'>;
  readonly paths: readonly string[];
}

async function fixture(): Promise<Fixture> {
  const owner = await seedSessionUser('owner');
  const { slug } = await seedAccountProject(owner.account, { tracker: 'console' });
  const memberId = await seedUser('member');
  await seedMembership(owner.account.id, memberId, 'member');
  const step = await seedJob(owner.account.id, slug, {
    kind: 'orchestrate',
    role: 'orchestrator',
    payload: { items: [], run: RUN, step: 1 },
  });
  const child = await seedJob(owner.account.id, slug, {
    kind: 'task',
    role: 'dev',
    payload: { items: [12], run: RUN },
    parentJobId: step,
  });
  const base = `/api/v1/projects/${slug}`;
  return {
    owner,
    member: { cookie: await seedSession(memberId) },
    paths: [
      `${base}/jobs`,
      `${base}/jobs/${step}`,
      `${base}/jobs/${child}`,
      `${base}/jobs/${step}/children`,
      `${base}/orchestration/runs/${RUN}`,
    ],
  };
}

async function bodyOf(user: Pick<SessionUser, 'cookie'>, path: string): Promise<unknown> {
  const response = await sendAsSession(user, 'GET', path);
  expect(response.status, path).toBe(200);
  return response.json();
}

describe('job DTOs and what a job cost (#1407)', () => {
  it('answers a member every job without a cost key, the other metrics kept', async () => {
    const { member, paths } = await fixture();
    for (const path of paths) {
      const keys = keysOf(await bodyOf(member, path));
      for (const costKey of JOB_COST_METRIC_KEYS) {
        expect(keys.has(costKey), `${path} carries ${costKey}`).toBe(false);
      }
      expect(keys.has('turns'), `${path} lost the other metrics`).toBe(true);
    }
  });

  it('answers the account owner the same jobs with their cost', async () => {
    const { owner, paths } = await fixture();
    for (const path of paths) {
      const keys = keysOf(await bodyOf(owner, path));
      for (const costKey of JOB_COST_METRIC_KEYS) {
        expect(keys.has(costKey), `${path} lacks ${costKey}`).toBe(true);
      }
    }
  });
});

describe('jobResultWithoutCost', () => {
  it('removes the cost members of metrics and keeps everything else', () => {
    expect(jobResultWithoutCost({ summary: 's', metrics: METRICS })).toEqual({
      summary: 's',
      metrics: { exitCode: 0, turns: 3, next: 'review' },
    });
  });

  it.each([null, { summary: 's' }, { metrics: null }, { metrics: [1] }, { metrics: 'x' }])(
    'answers %j unchanged',
    (result) => {
      expect(jobResultWithoutCost(result)).toEqual(result);
    },
  );
});
