import { env } from 'cloudflare:test';
import { AccountPushSendsRepo, type PushCapRule } from './account-push-sends.repo';

// #793 slice 3 (migration 0051): the spam cap of notice pushes — five per account per hour, claimed in one statement;
// the overflow of a closed window becomes one digest, taken once.

const ACME = '01M6YSNJ00000000000000PS01';
const OTHER = '01M6YSNJ00000000000000PS02';
const T0 = Date.parse('2026-11-28T10:00:00.000Z');
const HOUR = 3600_000;
const RULE: PushCapRule = { perWindow: 5, windowMs: HOUR };

const repo = (): AccountPushSendsRepo => new AccountPushSendsRepo(env.DB);

async function claims(accountId: string, count: number, from: number): Promise<boolean[]> {
  const admitted: boolean[] = [];
  for (let index = 0; index < count; index += 1) {
    admitted.push((await repo().claim(accountId, from + index, RULE)).admitted);
  }
  return admitted;
}

async function rowOf(
  accountId: string,
): Promise<{ window_start: number; attempts: number; pending: number } | null> {
  return env.DB.prepare(
    'SELECT window_start, attempts, pending FROM account_push_sends WHERE account_id = ?1',
  )
    .bind(accountId)
    .first();
}

beforeAll(async () => {
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, 'ps793-a', 'A', ?2)`).bind(
      ACME,
      new Date(T0).toISOString(),
    ),
    env.DB.prepare(`INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, 'ps793-b', 'B', ?2)`).bind(
      OTHER,
      new Date(T0).toISOString(),
    ),
  ]);
});

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM account_push_sends').run();
});

describe('AccountPushSendsRepo.claim', () => {
  it('admits five pushes in an hour and counts the rest as overflow, per account', async () => {
    expect(await claims(ACME, 7, T0)).toEqual([true, true, true, true, true, false, false]);
    // Another account has its own window.
    expect(await claims(OTHER, 6, T0)).toEqual([true, true, true, true, true, false]);
    expect(await rowOf(ACME)).toEqual({ window_start: T0, attempts: 7, pending: 0 });
  });

  it('opens a new window an hour after the first push and parks the closed window’s overflow', async () => {
    await claims(ACME, 7, T0);
    expect((await repo().claim(ACME, T0 + HOUR - 1, RULE)).admitted).toBe(false);
    const reopened = await repo().claim(ACME, T0 + HOUR, RULE);
    expect(reopened).toEqual({ admitted: true, attempts: 1 });
    expect(await rowOf(ACME)).toEqual({ window_start: T0 + HOUR, attempts: 1, pending: 3 });
  });

  it('lets exactly five of many simultaneous claims through', async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, index) => repo().claim(ACME, T0 + index, RULE)),
    );
    expect(results.filter((claim) => claim.admitted)).toHaveLength(5);
    expect(results.map((claim) => claim.attempts).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    );
  });

  it('refuses a rule or a clock it cannot count with', async () => {
    await expect(repo().claim(ACME, T0, { perWindow: 0, windowMs: HOUR })).rejects.toThrow(/per window/);
    await expect(repo().claim(ACME, T0, { perWindow: 5, windowMs: 0 })).rejects.toThrow(/window/);
    await expect(repo().claim(ACME, -1, RULE)).rejects.toThrow(/epoch/);
    await expect(repo().claim(ACME, 1.5, RULE)).rejects.toThrow(/epoch/);
  });
});

describe('AccountPushSendsRepo.takeDigests', () => {
  it('owes nothing while the window is open or had no overflow', async () => {
    await expect(repo().hasDigestsDue(T0, RULE)).resolves.toBe(false);
    await claims(ACME, 7, T0);
    await claims(OTHER, 3, T0);
    await expect(repo().hasDigestsDue(T0 + HOUR - 1, RULE)).resolves.toBe(false);
    await expect(repo().takeDigests(T0 + HOUR - 1, 10, RULE)).resolves.toEqual([]);
    // OTHER's window closes without overflow: no digest, and its row is left for the next claim to reopen.
    await expect(repo().hasDigestsDue(T0 + HOUR, RULE)).resolves.toBe(true);
    await expect(repo().takeDigests(T0 + HOUR, 10, RULE)).resolves.toEqual([{ accountId: ACME, count: 2 }]);
    await expect(repo().hasDigestsDue(T0 + HOUR, RULE)).resolves.toBe(false);
  });

  it('folds a closed idle window’s overflow into one digest and takes it once', async () => {
    await claims(ACME, 8, T0);
    await expect(repo().takeDigests(T0 + HOUR, 10, RULE)).resolves.toEqual([{ accountId: ACME, count: 3 }]);
    await expect(repo().takeDigests(T0 + HOUR, 10, RULE)).resolves.toEqual([]);
    expect(await rowOf(ACME)).toEqual({ window_start: T0, attempts: 0, pending: 0 });
    // The next claim opens a fresh window with nothing carried over.
    await expect(repo().claim(ACME, T0 + HOUR + 1, RULE)).resolves.toEqual({ admitted: true, attempts: 1 });
    expect(await rowOf(ACME)).toEqual({ window_start: T0 + HOUR + 1, attempts: 1, pending: 0 });
  });

  it('includes the overflow a new window parked, without waiting for that window to close', async () => {
    await claims(ACME, 9, T0);
    await repo().claim(ACME, T0 + HOUR, RULE);
    await expect(repo().takeDigests(T0 + HOUR + 60_000, 10, RULE)).resolves.toEqual([
      { accountId: ACME, count: 4 },
    ]);
    expect(await rowOf(ACME)).toEqual({ window_start: T0 + HOUR, attempts: 1, pending: 0 });
  });

  it('bounds one sweep to `limit` accounts, oldest window first, and leaves the rest for the next', async () => {
    await claims(OTHER, 6, T0 - 60_000);
    await claims(ACME, 7, T0);
    await expect(repo().takeDigests(T0 + HOUR, 1, RULE)).resolves.toEqual([{ accountId: OTHER, count: 1 }]);
    await expect(repo().takeDigests(T0 + HOUR, 1, RULE)).resolves.toEqual([{ accountId: ACME, count: 2 }]);
    await expect(repo().takeDigests(T0 + HOUR, 1, RULE)).resolves.toEqual([]);
  });

  it('refuses a limit it cannot bound by', async () => {
    await expect(repo().takeDigests(T0, 0, RULE)).rejects.toThrow(/limit/);
  });
});
