import { GateReadinessRepo } from './gate-readiness.repo';

type Row = Record<string, unknown>;

/**
 * D1 never hands back a malformed `json_group_array`, so the guard is reached through a stub that answers each
 * statement with the rows given, in order.
 */
function stubDb(answers: readonly (Row | readonly Row[] | null)[]): D1Database {
  const queue = [...answers];
  const next = (): Row | readonly Row[] | null => {
    if (queue.length === 0) {
      throw new Error('unexpected statement');
    }
    return queue.shift() ?? null;
  };
  const statement = {
    bind: () => statement,
    first: () => Promise.resolve(next()),
    all: () => Promise.resolve({ results: next() }),
  };
  return { prepare: () => statement } as unknown as D1Database;
}

const PROJECT: Row = { dispatch: 'pull', policy: null };

describe('GateReadinessRepo', () => {
  it('reads malformed or non-text role JSON as no live roles instead of failing the read', async () => {
    const repo = new GateReadinessRepo(
      stubDb([
        PROJECT,
        [
          { id: 'r1', name: 'a', roles: '[qa' },
          { id: 'r2', name: 'b', roles: null },
          { id: 'r3', name: 'c', roles: '{"qa":1}' },
        ],
      ]),
    );
    const placement = await repo.placementOf('demo');
    expect(placement?.runners.map((runner) => runner.liveRoles)).toEqual([[], [], []]);
  });

  it('keeps only known review roles from the role JSON', async () => {
    const repo = new GateReadinessRepo(
      stubDb([PROJECT, [{ id: 'r1', name: 'a', roles: '["qa","owner",7,"reviewer"]' }]]),
    );
    const placement = await repo.placementOf('demo');
    expect(placement?.runners[0]?.liveRoles).toEqual(['qa', 'reviewer']);
  });

  it('reads malformed shadow keys as none', async () => {
    const repo = new GateReadinessRepo(
      stubDb([{ at: '2026-12-01T00:00:00Z', verdict: 'mismatch', keys: 'nope' }]),
    );
    expect(await repo.latestShadowOf('demo', 3)).toEqual({
      at: '2026-12-01T00:00:00Z',
      pr: 3,
      agree: false,
      keys: [],
      merged: false,
    });
  });
});
