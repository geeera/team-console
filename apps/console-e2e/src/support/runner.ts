import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import {
  OWNER_ACCOUNT_ID,
  runnerAudienceOf,
  type ChildJobListDto,
  type ClaimResponse,
  type JobEventInput,
} from '@shared/contracts';
import { expect } from './fixtures';
import { localD1, seedApprovedItems, sqlText } from './tracker-seed';

/**
 * A real runner for the console-tracker specs: enrolled through the owner's one-time code with its own Ed25519 key,
 * calling the runner's HTTP API as the binary does (apps/runner/src/client/runner-jwt.ts). No browser.
 */
export interface E2eRunner {
  readonly id: string;
  readonly key: KeyObject;
}

const base64url = (value: string | Buffer): string => Buffer.from(value).toString('base64url');

/** EdDSA, `sub` the runner, this environment's audience, 4 minutes, one `jti` per call. */
export function runnerJwt(runner: E2eRunner): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'EdDSA' }));
  const claims = base64url(
    JSON.stringify({
      sub: runner.id,
      aud: runnerAudienceOf('local'),
      iat: now,
      exp: now + 240,
      jti: randomUUID(),
    }),
  );
  return `${header}.${claims}.${base64url(sign(null, Buffer.from(`${header}.${claims}`), runner.key))}`;
}

/**
 * The owner's code, then the runner's own enrolment with a fresh key pair: for `slug` alone, or with `'all'` for
 * every project of the account, present and future (#775).
 */
export async function enrolRunner(
  api: APIRequestContext,
  slug: string | 'all',
  options: { readonly version?: string; readonly name?: string } = {},
): Promise<E2eRunner> {
  const scope =
    slug === 'all' ? { projectScope: 'all' } : { projectScope: 'selected', allowedProjects: [slug] };
  const code = await api.post(`/api/v1/accounts/${OWNER_ACCOUNT_ID}/runners/enrolment-code`, {
    data: { name: options.name ?? 'E2E Mac', ...scope },
  });
  expect(code.status(), await code.text()).toBe(201);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const enrolled = await api.post('/api/v1/runner/enrol', {
    data: {
      code: ((await code.json()) as { code: string }).code,
      publicKey: { kty: 'OKP', crv: 'Ed25519', x: publicKey.export({ format: 'jwk' }).x },
      host: { os: 'darwin', arch: 'arm64', hostname: 'e2e-mac.local' },
      capabilities: { local: true, maxConcurrency: 1 },
      isolation: 'user',
      version: options.version ?? '0.3.0',
    },
  });
  expect(enrolled.status(), await enrolled.text()).toBe(201);
  return { id: ((await enrolled.json()) as { runnerId: string }).runnerId, key: privateKey };
}

/** A runner call that must succeed; answers its JSON body, `null` for an empty one. */
export async function asRunner(
  api: APIRequestContext,
  runner: E2eRunner,
  path: string,
  data: unknown,
): Promise<unknown> {
  const response = await api.post(`/api/v1/runner${path}`, {
    data,
    headers: { Authorization: `Bearer ${runnerJwt(runner)}` },
  });
  expect(response.status(), `${path}: ${await response.text()}`).toBeLessThan(300);
  const text = await response.text();
  return text === '' ? null : (JSON.parse(text) as unknown);
}

/** The status of a claim, whatever it is: 200 a job, 204 nothing to hand out. */
export async function claimStatus(api: APIRequestContext, runner: E2eRunner): Promise<number> {
  const response = await api.post('/api/v1/runner/jobs/claim', {
    data: {},
    headers: { Authorization: `Bearer ${runnerJwt(runner)}` },
  });
  return response.status();
}

/**
 * A claim that declares the runner check (#1059, as every release with PR 2 does): answers the check it was handed,
 * or `null` for a 204.
 */
export async function claimCheck(api: APIRequestContext, runner: E2eRunner): Promise<{ id: string } | null> {
  const response = await api.post('/api/v1/runner/jobs/claim', {
    data: { checks: ['smoke'] },
    headers: { Authorization: `Bearer ${runnerJwt(runner)}` },
  });
  expect(response.status(), await response.text()).toBeLessThan(300);
  if (response.status() === 204) {
    return null;
  }
  const body = (await response.json()) as { check?: { id: string } };
  return body.check ?? null;
}

/** The runner's report of a check it ran: a version for a pass, a reason code for a failure. */
export async function finishCheck(
  api: APIRequestContext,
  runner: E2eRunner,
  checkId: string,
  result:
    | { readonly result: 'passed'; readonly claudeVersion: string }
    | { readonly result: 'failed'; readonly reason: string },
): Promise<void> {
  await asRunner(api, runner, `/checks/${encodeURIComponent(checkId)}/finish`, {
    ...result,
    durationMs: 840,
  });
}

/** The items a run's step mints developer tasks for in these specs. */
const DEVELOPER_ITEMS = [1, 2] as const;

/**
 * Items #1 and #2 approved on a console-tracker project, so {@link orchestrateDevelopers} may mint their tasks: a child
 * is accepted only for an approved item (#1567). A project still on GitHub Issues holds no item rows and needs none.
 */
export async function seedDeveloperItems(workerIndex: number, slug: string): Promise<void> {
  await seedApprovedItems(
    workerIndex,
    slug,
    DEVELOPER_ITEMS.map((number) => ({ number, title: `Developer task ${String(number)}` })),
  );
}

/**
 * The runner claims the orchestrate step the owner started, mints developer tasks for items #1 and #2 with the step's
 * own token, and finishes asking for them. Answers the first minted task, the one the next claim hands out. On a
 * console-tracker project the items come from {@link seedDeveloperItems} first.
 */
export async function orchestrateDevelopers(
  api: APIRequestContext,
  runner: E2eRunner,
  slug: string,
  summary: string,
): Promise<ChildJobListDto['jobs'][number]> {
  const step = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
  expect(step.job.kind).toBe('orchestrate');
  const minted = await api.post(`/api/v1/projects/${slug}/jobs/${step.job.id}/children`, {
    data: { role: 'dev', items: DEVELOPER_ITEMS },
    headers: { Authorization: `Bearer ${step.jobToken}`, 'X-Runner-Jwt': runnerJwt(runner) },
  });
  expect(minted.status(), await minted.text()).toBe(201);
  await asRunner(api, runner, `/jobs/${step.job.id}/finish`, {
    result: 'finished',
    summary,
    metrics: { next: 'children' },
  });
  const [first] = ((await minted.json()) as ChildJobListDto).jobs;
  if (first === undefined) {
    throw new Error(`minting developer tasks answered no job for step ${step.job.id}`);
  }
  return first;
}

/** The runner claims `first`, the task the minting handed out first, and reports `events` on it. */
export async function claimDeveloper(
  api: APIRequestContext,
  runner: E2eRunner,
  first: ChildJobListDto['jobs'][number],
  events: readonly JobEventInput[],
): Promise<void> {
  const task = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
  expect(task.job.id).toBe(first.id);
  await asRunner(api, runner, `/jobs/${task.job.id}/events`, { events });
}

/**
 * On console-tracker project `slug` (of Playwright worker `workerIndex`), the owner starts the team, then
 * {@link orchestrateDevelopers} and {@link claimDeveloper}: one developer working, one queued.
 */
export async function runWithDeveloper(
  api: APIRequestContext,
  runner: E2eRunner,
  slug: string,
  workerIndex: number,
): Promise<void> {
  await seedDeveloperItems(workerIndex, slug);
  const started = await api.post(`/api/v1/projects/${slug}/orchestration/start`, { data: {} });
  expect(started.status(), await started.text()).toBe(201);
  const first = await orchestrateDevelopers(api, runner, slug, 'Two tasks for the developers.');
  // As the step does once each child exists (`backlog move N in-progress`): the queue no longer holds them.
  await localD1(
    workerIndex,
    `UPDATE items SET status = 'in-progress' WHERE project_slug = ${sqlText(slug)}
       AND number IN (${DEVELOPER_ITEMS.join(', ')})`,
  );
  await claimDeveloper(api, runner, first, [{ level: 'info', kind: 'started', payload: { skill: 'dev' } }]);
}
