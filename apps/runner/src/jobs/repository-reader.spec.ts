import type { JobReadTokenDto } from '@shared/contracts';
import { RunnerApiError, type ReadTokenAnswer } from '../client/runner-client';
import { sentinels } from '../testing/fake-console';
import { RepositoryReader, mayHoldReadToken } from './repository-reader';

const PRODUCT = { id: 7, fullName: 'acme/product' };
const grant: JobReadTokenDto = {
  tokenId: '01JC0000000000000000000001',
  token: sentinels.githubToken,
  expiresAt: '2026-12-31T13:00:00.000Z',
  repository: PRODUCT,
};
const token: ReadTokenAnswer = { kind: 'token', grant };
const refused = (status: number, problem: string | null) => new RunnerApiError(status, problem, 'no token');

function setup(answers: (ReadTokenAnswer | Error)[], repository: string | null = 'acme/product') {
  const events: string[] = [];
  const notices: Record<string, unknown>[] = [];
  const errors: unknown[] = [];
  const stop = new AbortController();
  const reader = new RepositoryReader({
    jobId: 'job',
    stopped: stop.signal,
    sourceEnv: { PATH: '/usr/bin', HOME: '/Users/runner', GIT_TRACE: '1' },
    console: {
      readToken: () => {
        events.push('ask');
        const answer = answers.shift() ?? new Error('not asked for');
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      },
      settleReadToken: async (_jobId, tokenId, input) => {
        events.push(`settle ${tokenId.slice(-1)} ${input.outcome} ${String(input.revoked)}`);
      },
    },
    github: {
      repository: async (id) => {
        events.push(`read ${String(id)}`);
        return repository === null ? null : { fullName: repository, defaultBranch: 'main', ownerId: 70 };
      },
      revoke: async () => {
        events.push('revoke');
        return true;
      },
    },
    notice: (payload) => notices.push(payload),
    onError: (error) => errors.push(error),
  });
  return { reader, events, notices, errors, stop };
}

describe('RepositoryReader (#1695)', () => {
  it('uses one token for GitHub’s word and for the fetch, and revokes it once the mirror is there', async () => {
    const { reader, events, notices } = setup([token]);
    const fallback = vi.fn();
    await expect(reader.lookupOr(fallback)(7)).resolves.toMatchObject({
      fullName: 'acme/product',
      ownerId: 70,
    });
    const access = await reader.accessTo(PRODUCT, '/empty');
    expect(access?.env).toMatchObject({ HOME: '/empty', GIT_CONFIG_NOSYSTEM: '1' });
    expect(access?.env).not.toHaveProperty('GIT_TRACE');
    await reader.fetched();
    await reader.close();
    expect(events).toEqual(['ask', 'read 7', 'revoke', 'settle 1 fetched true']);
    expect(fallback).not.toHaveBeenCalled();
    expect(notices).toEqual([{ repositoryAccess: 'console' }]);
  });

  it('asks nothing for a job that needs no token', async () => {
    const { reader, events } = setup([token]);
    await reader.fetched();
    await reader.close();
    expect(events).toEqual([]);
  });

  it('reports a fetch that did not come through as failed', async () => {
    const { reader, events } = setup([token]);
    await reader.accessTo(PRODUCT, '/empty');
    await reader.close();
    expect(events.slice(-2)).toEqual(['revoke', 'settle 1 failed true']);
  });

  it('reports a token no fetch took as unused', async () => {
    const { reader, events } = setup([token]);
    await reader.lookupOr(async () => null)(7);
    await reader.fetched();
    expect(events.slice(-2)).toEqual(['revoke', 'settle 1 unused true']);
  });

  it.each([
    ['switched off', refused(503, 'read-token-disabled'), []],
    ['older than read tokens', refused(404, 'not-found'), []],
    ['stopped', refused(503, 'read-token-stopped'), ['read-token-stopped']],
    [
      'not connected to the repository',
      refused(502, 'read-token-installation-missing'),
      ['read-token-installation-missing'],
    ],
    ['out of reach', new TypeError('network'), ['console-unreachable']],
  ])('leaves the computer its own access when the console is %s', async (_label, answer, reasons) => {
    const { reader, notices, events } = setup([answer]);
    const own = { fullName: 'acme/product', ownerId: 70 };
    await expect(reader.lookupOr(async () => own)(7)).resolves.toBe(own);
    await expect(reader.accessTo(PRODUCT, '/empty')).resolves.toBeNull();
    await reader.close();
    expect(events).toEqual(['ask']);
    expect(notices).toEqual(reasons.map((reason) => ({ repositoryAccess: 'computer', reason })));
  });

  it('says that the app has no access when that is why there is no token', async () => {
    const missing = setup([refused(502, 'read-token-installation-missing')]);
    await missing.reader.accessTo(PRODUCT, '/empty');
    expect(missing.reader.noAccess).toContain('GitHub app has no access');
    const off = setup([refused(503, 'read-token-disabled')]);
    await off.reader.accessTo(PRODUCT, '/empty');
    expect(off.reader.noAccess).toBeUndefined();
  });

  it('settles a token lost on its way and asks once more', async () => {
    const { reader, events } = setup([{ kind: 'live', tokenId: '01JC0000000000000000000009' }, token]);
    await reader.accessTo(PRODUCT, '/empty');
    expect(events).toEqual(['ask', 'settle 9 unknown false', 'ask', 'read 7']);
  });

  // Once the console gave a token there is no other way: neither the public answer nor the computer's own access.
  it.each([
    ['another repository than the job names', { ...PRODUCT, id: 8 }, 'acme/product', 'repository-changed'],
    ['a repository GitHub does not answer with', PRODUCT, null, 'repository-no-access'],
    ['a repository that was renamed', PRODUCT, 'acme/renamed', 'repository-changed'],
  ])('refuses the job for %s, and ends the token unused', async (_label, accepted, repository, reason) => {
    const { reader, events } = setup([token], repository);
    await expect(reader.accessTo(accepted, '/empty')).rejects.toMatchObject({ reason });
    await expect(reader.accessTo(accepted, '/empty')).rejects.toMatchObject({ reason });
    await reader.close();
    expect(events.filter((event) => event === 'ask')).toHaveLength(1);
    expect(events.slice(-2)).toEqual(['revoke', 'settle 1 unused true']);
  });

  it('asks for no token once the job is stopped', async () => {
    const { reader, events, stop } = setup([token]);
    stop.abort();
    await expect(reader.accessTo(PRODUCT, '/empty')).rejects.toBe(stop.signal.reason);
    expect(events).toEqual([]);
  });

  it('goes no further when the job is stopped while the token is being ended', async () => {
    const { reader, events, stop } = setup([token]);
    await reader.accessTo(PRODUCT, '/empty');
    const fetched = reader.fetched();
    stop.abort();
    await expect(fetched).rejects.toBe(stop.signal.reason);
    expect(events.slice(-2)).toEqual(['revoke', 'settle 1 fetched true']);
  });

  it('revokes at once when the job is stopped during the fetch, and only once', async () => {
    const { reader, events, stop } = setup([token]);
    const access = await reader.accessTo(PRODUCT, '/empty');
    stop.abort();
    expect(access?.signal?.aborted).toBe(true);
    await reader.revoke();
    await reader.close();
    expect(events.slice(-2)).toEqual(['revoke', 'settle 1 failed true']);
  });
});

describe('mayHoldReadToken', () => {
  it.each([
    [{ kind: 'user', hasOwnJobUser: true }, true],
    // Slots that share one job user see each other's jobs (ADR 0014).
    [{ kind: 'user' }, false],
    [{ kind: 'user', hasOwnJobUser: false }, false],
    [{ kind: 'container', hasOwnJobUser: true }, false],
    [{ kind: 'none', hasOwnJobUser: true }, false],
    [{ kind: 'actions-ephemeral' }, false],
  ] as const)('%j: %s', (backend, expected) => {
    expect(mayHoldReadToken(backend)).toBe(expected);
  });
});
