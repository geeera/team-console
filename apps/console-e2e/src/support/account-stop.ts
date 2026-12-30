import type { Page } from '@playwright/test';
import { OWNER_ACCOUNT_ID, type AccountMembershipListDto } from '@shared/contracts';
import { seedConsoleProjects } from './console-project';
import { expect } from './fixtures';
import { rewriteJson } from './route-body';
import { enrolRunner } from './runner';
import { apiClient, useApiKey, type Stack } from './stack';
import { approvedItemSql, localD1, sqlText } from './tracker-seed';

/** The console-tracker project the stopped jobs belong to, and a GitHub-tracker one the console cannot stop. */
export const STOP_PROJECT = 'design-board';
export const OUTSIDE_PROJECT = 'team-console';

const MINUTE_MS = 60_000;
const iso = (minutesFromNow: number): string =>
  new Date(Date.now() + minutesFromNow * MINUTE_MS).toISOString();
const jobId = (n: number): string => `01E2E1559JB00000000000000${n}`;

/** The job on the computer that is in touch. */
export const ONLINE_JOB_ID = jobId(1);

/**
 * Work in every state a stop meets (#1559): a job on a computer in touch, one on a computer silent for an hour, one in
 * GitHub Actions, and two in the queue.
 */
export async function seedRunningWork(stack: Stack, workerIndex: number): Promise<void> {
  await seedConsoleProjects(stack, workerIndex, {
    repos: [`geeera/${STOP_PROJECT}`, `geeera/${OUTSIDE_PROJECT}`],
    consoleProjects: [{ slug: STOP_PROJECT, prefix: 'DB' }],
  });
  const api = await apiClient(stack);
  let runners: readonly string[];
  try {
    // Only a project on an API key is ever sent to GitHub Actions.
    await useApiKey(api, STOP_PROJECT);
    const enrolled: string[] = [];
    for (const name of ['mac-studio', 'mac-mini', 'github-actions']) {
      enrolled.push((await enrolRunner(api, STOP_PROJECT, { name })).id);
    }
    runners = enrolled;
  } finally {
    await api.dispose();
  }
  const [online = '', silent = '', actions = ''] = runners;
  const live = (n: number, kind: string, role: string, item: number, runner: string, actionsRunId?: string) =>
    `INSERT INTO jobs (id, account_id, project_slug, kind, role, payload, requested_by, state, runner_id, token_hash,
       created_at, claimed_at, started_at, lease_until, dispatch, actions_run_id)
     VALUES (${[jobId(n), OWNER_ACCOUNT_ID, STOP_PROJECT, kind, role, JSON.stringify({ items: [item] })]
       .concat('owner', 'running', runner, String(n).repeat(64), iso(-12), iso(-11), iso(-11), iso(20))
       .map(sqlText)
       .join(', ')},
       ${actionsRunId === undefined ? "'pull', NULL" : `'actions', ${sqlText(actionsRunId)}`});`;
  const queued = (n: number, item: number) =>
    `INSERT INTO jobs (id, account_id, project_slug, kind, role, payload, requested_by, created_at)
     VALUES (${[jobId(n), OWNER_ACCOUNT_ID, STOP_PROJECT, 'task', 'dev', JSON.stringify({ items: [item] })]
       .concat('owner', iso(-2))
       .map(sqlText)
       .join(', ')});`;
  await localD1(
    workerIndex,
    [
      ...[1, 2, 3, 4, 5].map((number) =>
        approvedItemSql(STOP_PROJECT, { number, title: `Canvas step ${number}` }, iso(-60)),
      ),
      `UPDATE runners SET last_seen_at = ${sqlText(iso(0))} WHERE id = ${sqlText(online)};`,
      `UPDATE runners SET last_seen_at = ${sqlText(iso(-60))} WHERE id = ${sqlText(silent)};`,
      live(1, 'task', 'dev', 1, online),
      live(2, 'task', 'dev', 2, silent),
      live(3, 'task', 'dev', 3, actions, '1234567890'),
      queued(4, 4),
      queued(5, 5),
    ].join('\n'),
  );
}

/** The team run of the stopped project, its first step at work on the computer in touch. */
export async function seedRunUnderWay(stack: Stack, workerIndex: number): Promise<void> {
  const api = await apiClient(stack);
  try {
    const started = await api.post(`/api/v1/projects/${STOP_PROJECT}/orchestration/start`, { data: {} });
    expect(started.status(), await started.text()).toBe(201);
  } finally {
    await api.dispose();
  }
  await localD1(
    workerIndex,
    `UPDATE jobs SET state = 'running', runner_id = (SELECT runner_id FROM jobs WHERE id = ${sqlText(ONLINE_JOB_ID)}),
       token_hash = ${sqlText('9'.repeat(64))}, claimed_at = ${sqlText(iso(-1))}, started_at = ${sqlText(iso(-1))},
       lease_until = ${sqlText(iso(20))}
     WHERE project_slug = ${sqlText(STOP_PROJECT)} AND kind = 'orchestrate';`,
  );
}

/** What the runner's own report of the end writes. */
export async function reportEnded(workerIndex: number, id: string): Promise<void> {
  await localD1(
    workerIndex,
    `UPDATE jobs SET stop_confirmed_at = ${sqlText(iso(0))} WHERE id = ${sqlText(id)} AND stop_id IS NOT NULL;`,
  );
}

async function routeAccounts(
  page: Page,
  change: (list: AccountMembershipListDto) => AccountMembershipListDto,
): Promise<void> {
  await page.route(
    (url) => url.pathname === '/api/v1/accounts',
    (route) => rewriteJson<AccountMembershipListDto>(route, change),
  );
}

/** The console as every environment has it today: the local stack alone offers the control. */
export async function hideStop(page: Page): Promise<void> {
  await routeAccounts(page, (list) => ({ ...list, isStopOffered: false }));
}

/** The accounts as someone who owns none of them reads them. */
export async function asMemberOnly(page: Page): Promise<void> {
  await routeAccounts(page, (list) => ({
    ...list,
    accounts: list.accounts.map((account) => ({ ...account, role: 'member' })),
  }));
}
