import { RunnerApiError } from '../client/runner-client';
import { OneUseToken, type TokenAnswer, type TokenGrant } from './one-use-token';

interface Use {
  readonly outcome: string;
}

const grant: TokenGrant = { tokenId: 't1', token: 'secret-value' };

function setup(answers: TokenAnswer<TokenGrant>[] = []) {
  const events: string[] = [];
  const errors: unknown[] = [];
  const deps = {
    name: 'test token',
    ask: vi.fn(() => {
      const answer = answers.shift();
      return answer === undefined ? Promise.reject(new Error('not asked for')) : Promise.resolve(answer);
    }),
    settle: vi.fn((tokenId: string, input: Use & { readonly revoked: boolean }) => {
      events.push(`${tokenId} ${input.outcome} ${String(input.revoked)}`);
      return Promise.resolve();
    }),
    revoke: vi.fn(() => {
      events.push('revoke');
      return Promise.resolve(true);
    }),
    lost: { outcome: 'unknown' },
    assertRunning: vi.fn(),
    onError: (error: unknown) => {
      errors.push(error);
    },
  };
  return { token: new OneUseToken<TokenGrant, Use>(deps), deps, events, errors };
}

describe('the life of a one-use token (#1371)', () => {
  it('revokes the token, then reports the last use that was noted', async () => {
    const { token, events } = setup();
    await token.use(grant, { outcome: 'unused' }, async (note) => {
      note({ outcome: 'refused' });
      note({ outcome: 'pushed' });
      await Promise.resolve();
    });
    expect(events).toEqual(['revoke', 't1 pushed true']);
  });

  it('revokes and reports a token whose use failed, and passes the failure on', async () => {
    const { token, events } = setup();
    await expect(
      token.use(grant, { outcome: 'unused' }, () => Promise.reject(new Error('no network'))),
    ).rejects.toThrow('no network');
    expect(events).toEqual(['revoke', 't1 unused true']);
  });

  it('revokes once when the job ends during the use', async () => {
    const { token, deps, events } = setup();
    await token.use(grant, { outcome: 'unused' }, async () => {
      expect(await token.revokeLive()).toBe(true);
    });
    expect(deps.revoke).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['revoke', 't1 unused true']);
  });

  it('has nothing to revoke before a use and after it', async () => {
    const { token, deps } = setup();
    expect(await token.revokeLive()).toBe(false);
    await token.use(grant, { outcome: 'unused' }, () => Promise.resolve());
    expect(await token.revokeLive()).toBe(false);
    expect(deps.revoke).toHaveBeenCalledTimes(1);
  });

  it('names a token GitHub did not revoke by its id, never by its value', async () => {
    const { token, deps, events, errors } = setup();
    deps.revoke.mockResolvedValue(false);
    await token.use(grant, { outcome: 'unused' }, () => Promise.resolve());
    expect(events).toEqual(['t1 unused false']);
    expect(errors.map(String)).toEqual(['Error: test token t1 was not revoked; it ends at its expiry']);
  });

  it('reports a token lost on its way, then asks once more', async () => {
    const { token, events } = setup([
      { kind: 'live', tokenId: 't0' },
      { kind: 'token', grant },
    ]);
    expect(await token.ask()).toBe(grant);
    expect(events).toEqual(['t0 unknown false']);
  });

  it('gives up when an earlier token is live even then', async () => {
    const { token, deps } = setup([
      { kind: 'live', tokenId: 't0' },
      { kind: 'live', tokenId: 't0' },
    ]);
    expect(await token.ask()).toBeNull();
    expect(deps.ask).toHaveBeenCalledTimes(2);
  });

  it('asks for no token once the job has ended', async () => {
    const { token, deps } = setup([{ kind: 'token', grant }]);
    deps.assertRunning.mockImplementation(() => {
      throw new Error('ended');
    });
    await expect(token.ask()).rejects.toThrow('ended');
    expect(deps.ask).not.toHaveBeenCalled();
  });

  it('keeps a report the console could not take, and sends it before the next token', async () => {
    const { token, deps, events } = setup([{ kind: 'token', grant: { tokenId: 't2', token: 'x' } }]);
    deps.settle.mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce(new Error('down'));
    await token.use(grant, { outcome: 'pushed' }, () => Promise.resolve());
    expect(events).toEqual(['revoke']);
    await token.ask();
    expect(events).toEqual(['revoke', 't1 pushed true']);
    await token.reportAgain();
    expect(deps.settle).toHaveBeenCalledTimes(3);
  });

  it('drops a report the console refused for good', async () => {
    const { token, deps } = setup();
    deps.settle.mockRejectedValueOnce(new RunnerApiError(409, 'vcs-token-settled', 'settled already'));
    await token.use(grant, { outcome: 'pushed' }, () => Promise.resolve());
    await token.reportAgain();
    expect(deps.settle).toHaveBeenCalledTimes(1);
  });

  it('ends a token that arrived after the job had ended, unused', async () => {
    const { token, deps, events } = setup();
    deps.assertRunning.mockImplementation(() => {
      throw new Error('ended');
    });
    const work = vi.fn();
    await expect(token.use(grant, { outcome: 'unused' }, work)).rejects.toThrow('ended');
    expect(work).not.toHaveBeenCalled();
    expect(events).toEqual(['revoke', 't1 unused true']);
  });

  it('holds a token until it is released, once, with the use noted last', async () => {
    const { token, events } = setup();
    await token.hold(grant, { outcome: 'unused' });
    token.note({ outcome: 'fetched' });
    expect(events).toEqual([]);
    await token.release();
    await token.release();
    token.note({ outcome: 'late' });
    expect(events).toEqual(['revoke', 't1 fetched true']);
  });
});
