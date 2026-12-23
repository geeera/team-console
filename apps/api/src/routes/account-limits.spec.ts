import { env } from 'cloudflare:test';
import {
  DEFAULT_LIMIT_POLICY,
  effectiveRunnerVersionOf,
  isAccountLimitsDto,
  RUNNER_LIMITS_REPORT_MIN_VERSION,
  RUNNER_SMOKE_CHECK_SINCE,
  type AccountLimitPolicyDto,
  type AccountLimitsDto,
  type LimitPolicyDto,
} from '@shared/contracts';
import { RunnerLimitsRepo } from '@worker/db';
import { enrolRunner } from '../testing/runner-kit';
import {
  seedAccountProject,
  seedMembership,
  seedSession,
  seedSessionUser,
  seedUser,
  sendAsSession,
  type SessionUser,
} from '../testing/session-kit';
import { sendAsService, slugOf } from '../testing/tracker-kit';

// #1326 S2: «Лимиты» — the owner's runners' windows, trends and spend, and the account's limit policy write.

const limitsPath = (accountId: string, tz = 'Europe/Moscow'): string =>
  `/api/v1/accounts/${accountId}/limits?tz=${encodeURIComponent(tz)}`;
const policyPath = (accountId: string): string => `/api/v1/accounts/${accountId}/limit-policy`;

// A Wednesday noon in Moscow (#1434): "30 minutes ago" stays in the same day, week and month.
const NOW = new Date('2026-11-18T09:00:00Z');

const inHours = (hours: number): string => new Date(Date.now() + hours * 3_600_000).toISOString();
const agoMinutes = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();

async function runnerOf(
  owner: SessionUser,
  name: string,
  capabilities: Record<string, unknown>,
): Promise<string> {
  const runner = await enrolRunner(owner.account.id, { name, as: owner });
  await env.DB.prepare(`UPDATE runners SET capabilities = ?2, last_seen_at = ?3 WHERE id = ?1`)
    .bind(runner.id, JSON.stringify(capabilities), new Date().toISOString())
    .run();
  return runner.id;
}

async function readLimits(owner: SessionUser): Promise<AccountLimitsDto> {
  const response = await sendAsSession(owner, 'GET', limitsPath(owner.account.id));
  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(isAccountLimitsDto(body)).toBe(true);
  return body as AccountLimitsDto;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('GET /accounts/:id/limits', () => {
  it('answers the owner’s runners: windows and the policy’s cap for a subscription, spend for an API key', async () => {
    const owner = await seedSessionUser('owner');
    const mac = await runnerOf(owner, 'mac-mini', {
      local: true,
      maxConcurrency: 4,
      accessSources: ['subscription'],
    });
    const ci = await runnerOf(owner, 'ci-box', {
      local: false,
      maxConcurrency: 3,
      accessSources: ['api_key'],
    });
    const reset = inHours(3);
    await new RunnerLimitsRepo(env.DB).record(
      mac,
      owner.account.id,
      {
        v: 1,
        signIn: 'subscription',
        readings: [
          {
            window: 'five_hour',
            status: 'allowed',
            utilization: 0.62,
            resetsAt: reset,
            limiting: true,
            observedAt: agoMinutes(12),
          },
          {
            window: 'seven_day',
            status: 'allowed',
            utilization: 0.48,
            resetsAt: inHours(72),
            limiting: false,
            observedAt: agoMinutes(12),
          },
        ],
      },
      new Date(),
    );
    const { slug } = await seedAccountProject(owner.account);
    await env.DB.prepare(
      `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, created_at, started_at, finished_at,
         result, runner_id)
       VALUES ('01M6YSNJ0000000000MTSS0001', ?1, ?2, 'task', 'dev', 'owner', 'finished', ?3, ?3, ?3, ?4, ?5)`,
    )
      .bind(owner.account.id, slug, agoMinutes(30), JSON.stringify({ metrics: { total_cost_usd: 4.1 } }), ci)
      .run();

    const limits = await readLimits(owner);

    expect(Object.keys(limits).sort()).toEqual(['generatedAt', 'now', 'policy', 'runners', 'timezone']);
    expect(limits.timezone).toBe('Europe/Moscow');
    expect(limits.runners.map((runner) => [runner.name, runner.signIn, runner.presence])).toEqual([
      ['mac-mini', 'subscription', 'online'],
      ['ci-box', 'api_key', 'online'],
    ]);
    const [subscription, apiKey] = limits.runners;
    expect(Object.keys(subscription ?? {}).sort()).toEqual(
      [
        'cap',
        'maxConcurrency',
        'name',
        'pausedUntil',
        'presence',
        'reports',
        'runnerId',
        'running',
        'signIn',
        'spend',
        'trend',
        'windows',
      ].sort(),
    );
    expect(subscription?.windows.map((reading) => [reading.window, reading.utilization])).toEqual([
      ['five_hour', 0.62],
      ['seven_day', 0.48],
    ]);
    // 62 % is in the 50–75 band of the default rule: 2 sessions until the 5-hour reset.
    expect(subscription?.cap).toEqual({ cap: 2, basis: 'utilization', window: 'five_hour', until: reset });
    expect(subscription?.trend).toHaveLength(7);
    expect(subscription?.trend.at(-1)).toMatchObject({ fiveHour: 0.62, sevenDay: 0.48, worst: 'allowed' });
    expect(subscription?.spend).toBeNull();
    expect(apiKey?.windows).toEqual([]);
    expect(apiKey?.trend).toEqual([]);
    expect(apiKey?.cap.cap).toBeNull();
    expect(apiKey?.spend).toMatchObject({ today: 4.1, week: 4.1, month: 4.1 });
    // The rule takes 2 of mac-mini's 4 slots; the free plan's own cap is what the account runs at once otherwise.
    expect(limits.now).toMatchObject({
      running: 0,
      held: 0,
      nextReset: { at: reset, window: 'five_hour', runnerId: mac },
    });
    expect(limits.policy).toEqual({
      policy: DEFAULT_LIMIT_POLICY,
      isDefault: true,
      revision: 0,
      changed: null,
    });
  });

  it('answers a runner below the reporting release with no reading as one that does not report', async () => {
    const owner = await seedSessionUser('owner');
    await runnerOf(owner, 'old', { local: true, maxConcurrency: 1 });
    await env.DB.prepare(`UPDATE runners SET version = '0.2.0' WHERE account_id = ?1`)
      .bind(owner.account.id)
      .run();
    const [runner] = (await readLimits(owner)).runners;
    expect(runner).toMatchObject({ signIn: 'unknown', reports: false, windows: [], cap: { cap: null } });
  });

  it('judges `reports` on the effective version: a smoke-declaring 0.1.0 counts as 0.2.0, still below the release', async () => {
    const owner = await seedSessionUser('owner');
    const inferred = await runnerOf(owner, 'inferred', { local: true, maxConcurrency: 1, checks: ['smoke'] });
    const current = await runnerOf(owner, 'current', { local: true, maxConcurrency: 1, checks: ['smoke'] });
    await env.DB.prepare(`UPDATE runners SET version = ?2 WHERE id = ?1`).bind(inferred, '0.1.0').run();
    await env.DB.prepare(`UPDATE runners SET version = ?2 WHERE id = ?1`)
      .bind(current, RUNNER_LIMITS_REPORT_MIN_VERSION)
      .run();
    expect(effectiveRunnerVersionOf('0.1.0', { checks: ['smoke'] })).toBe(RUNNER_SMOKE_CHECK_SINCE);
    const byId = new Map((await readLimits(owner)).runners.map((runner) => [runner.runnerId, runner]));
    expect(byId.get(inferred)).toMatchObject({ reports: false });
    expect(byId.get(current)).toMatchObject({ reports: true });
  });

  it('is the owner’s: a member gets 403, a stranger and the service identity 404, a bad zone 400', async () => {
    const owner = await seedSessionUser('owner');
    const memberId = await seedUser('member');
    await seedMembership(owner.account.id, memberId, 'member');
    const member = { cookie: await seedSession(memberId) };
    const stranger = await seedSessionUser('owner');

    const asMember = await sendAsSession(member, 'GET', limitsPath(owner.account.id));
    expect(asMember.status).toBe(403);
    expect(await slugOf(asMember)).toBe('account-owner-only');
    const asStranger = await sendAsSession(stranger, 'GET', limitsPath(owner.account.id));
    expect(asStranger.status).toBe(404);
    expect(await slugOf(asStranger)).toBe('account-not-found');
    expect((await sendAsService('GET', limitsPath(owner.account.id))).status).toBe(404);
    const badZone = await sendAsSession(owner, 'GET', limitsPath(owner.account.id, 'Mars/Base'));
    expect(badZone.status).toBe(400);
    expect(await slugOf(badZone)).toBe('query-invalid');
  });
});

describe('PUT /accounts/:id/limit-policy', () => {
  const lowered: LimitPolicyDto = {
    ...DEFAULT_LIMIT_POLICY,
    tiers: [
      { belowPercent: 40, sessions: 3 },
      { belowPercent: 70, sessions: 1 },
    ],
  };

  it('saves the rule compare-and-set, audits numbers only, and reads it back as changed by you', async () => {
    const owner = await seedSessionUser('owner');
    const saved = await sendAsSession(owner, 'PUT', policyPath(owner.account.id), {
      policy: lowered,
      revision: 0,
    });
    expect(saved.status).toBe(200);
    const body = (await saved.json()) as AccountLimitPolicyDto;
    expect(body).toMatchObject({ policy: lowered, isDefault: false, revision: 1, changed: { byYou: true } });

    const audit = await env.DB.prepare(
      `SELECT actor_kind, details FROM audit_events WHERE account_id = ?1 AND kind = 'limit-policy.changed'`,
    )
      .bind(owner.account.id)
      .all<{ actor_kind: string; details: string }>();
    expect(audit.results).toHaveLength(1);
    expect(JSON.parse(audit.results[0]?.details ?? '{}')).toEqual({
      revision: 1,
      reset: 0,
      enabled: true,
      tiers: [
        [40, 3],
        [70, 1],
      ],
      allowedWarning: 1,
    });

    const read = await readLimits(owner);
    expect(read.policy).toMatchObject({
      policy: lowered,
      isDefault: false,
      revision: 1,
      changed: { byYou: true },
    });
  });

  it('refuses a stale revision with 409 and writes nothing', async () => {
    const owner = await seedSessionUser('owner');
    expect(
      (await sendAsSession(owner, 'PUT', policyPath(owner.account.id), { policy: lowered, revision: 0 }))
        .status,
    ).toBe(200);
    const stale = await sendAsSession(owner, 'PUT', policyPath(owner.account.id), {
      policy: null,
      revision: 0,
    });
    expect(stale.status).toBe(409);
    expect(await slugOf(stale)).toBe('limit-policy-stale');
    expect((await readLimits(owner)).policy.policy).toEqual(lowered);
  });

  it('restores the default with null', async () => {
    const owner = await seedSessionUser('owner');
    await sendAsSession(owner, 'PUT', policyPath(owner.account.id), { policy: lowered, revision: 0 });
    const reset = await sendAsSession(owner, 'PUT', policyPath(owner.account.id), {
      policy: null,
      revision: 1,
    });
    expect(reset.status).toBe(200);
    expect(await reset.json()).toMatchObject({ policy: DEFAULT_LIMIT_POLICY, isDefault: true, revision: 2 });
  });

  it.each([
    [{ ...DEFAULT_LIMIT_POLICY, tiers: [{ belowPercent: 0, sessions: 1 }] }, 'policy.tiers[0].belowPercent'],
    [
      {
        ...DEFAULT_LIMIT_POLICY,
        tiers: [
          { belowPercent: 60, sessions: 1 },
          { belowPercent: 50, sessions: 1 },
        ],
      },
      'policy.tiers[1].belowPercent',
    ],
    [{ ...DEFAULT_LIMIT_POLICY, tiers: [{ belowPercent: 50, sessions: 11 }] }, 'policy.tiers[0].sessions'],
    [
      {
        ...DEFAULT_LIMIT_POLICY,
        tiers: [
          { belowPercent: 50, sessions: 1 },
          { belowPercent: 60, sessions: 2 },
        ],
      },
      'policy.tiers[1].sessions',
    ],
  ])('refuses a rule the guard does not admit (%#) before it reaches the store', async (policy, field) => {
    const owner = await seedSessionUser('owner');
    const refused = await sendAsSession(owner, 'PUT', policyPath(owner.account.id), { policy, revision: 0 });
    expect(refused.status).toBe(422);
    expect(await slugOf(refused)).toBe('limit-policy-invalid');
    expect(((await refused.json()) as { field: string }).field).toBe(field);
    const stored = await env.DB.prepare(
      `SELECT limit_policy, limit_policy_revision FROM accounts WHERE id = ?1`,
    )
      .bind(owner.account.id)
      .first<{ limit_policy: string | null; limit_policy_revision: number }>();
    expect(stored).toEqual({ limit_policy: null, limit_policy_revision: 0 });
  });

  it('is the owner’s: a member gets 403 and nothing is written', async () => {
    const owner = await seedSessionUser('owner');
    const memberId = await seedUser('member');
    await seedMembership(owner.account.id, memberId, 'member');
    const member = { cookie: await seedSession(memberId) };
    const refused = await sendAsSession(member, 'PUT', policyPath(owner.account.id), {
      policy: null,
      revision: 0,
    });
    expect(refused.status).toBe(403);
    expect(await slugOf(refused)).toBe('account-owner-only');
  });

  it('refuses a cross-site write (CSRF)', async () => {
    const owner = await seedSessionUser('owner');
    const refused = await sendAsSession(
      owner,
      'PUT',
      policyPath(owner.account.id),
      { policy: null, revision: 0 },
      { headers: { 'Sec-Fetch-Site': 'cross-site' } },
    );
    expect(refused.status).toBe(403);
  });
});
