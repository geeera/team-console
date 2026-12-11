import { decisionWorld, idsAs, seedDecision, type DecisionWorld } from '../testing/decision-log-kit';

// #1327 S2 (architect note §4): Russian and English word forms end to end — the JS stemmer on both sides, FTS5's
// `porter unicode61` tokenizer on D1 (the only place the English half runs), the route's query check in between.

interface Seeded {
  readonly world: DecisionWorld;
  readonly ru: number;
  readonly yo: number;
  readonly en: number;
  readonly release: number;
  readonly stored: number;
}

async function seeded(): Promise<Seeded> {
  const world = await decisionWorld();
  const row = (ownerSaid: string, number: number, day: number) =>
    seedDecision(world.account, world.slug, {
      kind: 'scope',
      ownerSaid,
      title: 'Item',
      number,
      decidedAt: `2026-12-0${String(day)}T10:00:00Z`,
    });
  return {
    world,
    ru: await row('Решение про хранилище принято', 11, 1),
    yo: await row('Ёлка на демо', 12, 2),
    en: await row('Storage decided', 13, 3),
    release: await row('Approve the release plan', 14, 4),
    stored: await row('Logs are stored in R2', 15, 5),
  };
}

const search = (world: DecisionWorld, q: string): Promise<number[]> =>
  idsAs(world.owner, `?q=${encodeURIComponent(q)}`);

describe('GET /api/v1/decisions?q= (FTS5 + stemmer through the route)', () => {
  it('finds Russian word forms', async () => {
    const { world, ru, yo } = await seeded();
    expect(await search(world, 'решения')).toEqual([ru]);
    expect(await search(world, 'хранилища')).toEqual([ru]);
    expect(await search(world, 'Хранилищем')).toEqual([ru]);
    // `ё` folds to `е` on both sides.
    expect(await search(world, 'елка')).toEqual([yo]);
    expect(await search(world, 'ёлку')).toEqual([yo]);
  });

  it('finds English word forms', async () => {
    const { world, en, release, stored } = await seeded();
    expect(await search(world, 'storages')).toEqual([en]);
    expect(await search(world, 'decide')).toEqual([en]);
    expect(await search(world, 'approved')).toEqual([release]);
    expect(await search(world, 'store')).toEqual([stored]);
    expect(await search(world, 'stores')).toEqual([stored]);
  });

  it('finds an item by its number', async () => {
    const { world, en } = await seeded();
    expect(await search(world, '13')).toEqual([en]);
  });

  it('ANDs the words, and reads operators as words', async () => {
    const { world, ru } = await seeded();
    expect(await search(world, 'решение storage')).toEqual([]);
    expect(await search(world, 'решение принято')).toEqual([ru]);
    expect(await search(world, 'хранилище OR елка')).toEqual([]);
    expect(await search(world, 'NEAR(хранилище елка)')).toEqual([]);
    expect(await search(world, 'stor*')).toEqual([]);
  });

  it('answers a query with nothing searchable with an empty page, never a 500', async () => {
    const { world } = await seeded();
    expect(await search(world, '"')).toEqual([]);
    expect(await search(world, '*')).toEqual([]);
    expect(await search(world, '^-:')).toEqual([]);
  });
});
