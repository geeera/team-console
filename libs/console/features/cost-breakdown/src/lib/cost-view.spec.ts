import { TestBed } from '@angular/core/testing';
import { ApplicationInitStatus } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideConsoleI18n, TranslocoService } from '@console/shared/i18n';
import { firstValueFrom } from 'rxjs';
import { costFixture } from './cost.fixture';
import { costViewOf, type CostView } from './cost-view';

describe('costViewOf', () => {
  let transloco: TranslocoService;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), provideConsoleI18n()],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    transloco = TestBed.inject(TranslocoService);
    await firstValueFrom(transloco.load('ru'));
    transloco.setActiveLang('ru');
  });

  const plain = (text: string | null | undefined): string => (text ?? '').replace(/\s/g, ' ');
  const viewOf = (cost: ReturnType<typeof costFixture>): CostView =>
    costViewOf(cost, 'ru', (key, params) => transloco.translate(key, params));
  const headOf = (cost: ReturnType<typeof costFixture>): [string, string] => {
    const view = viewOf(cost);
    return [plain(view.headline), plain(view.second)];
  };

  it('leads with the money on an API key', () => {
    expect(headOf(costFixture({ pricing: 'api' }, { limit: null }))).toEqual(['12,40 $', '']);
  });

  it('leads with the share of the limit on a subscription, the money second and as an estimate', () => {
    expect(headOf(costFixture())).toEqual(['≈ 3,4 % недельного лимита', '≈ 12,40 $ по ценам API']);
  });

  it('leads with the money when the share is unknown, and says so', () => {
    const cost = costFixture({}, { limit: [{ runner: null, share: null, unknown: 7 }] });
    expect(headOf(cost)).toEqual(['≈ 12,40 $ по ценам API', 'доля недельного лимита неизвестна']);
    const tinyFloor = costFixture({}, { limit: [{ runner: 'mac', share: 0.002, unknown: 2 }] });
    expect(headOf(tinyFloor)[1]).toBe('доля недельного лимита неизвестна');
  });

  it('claims no share finer than the runner’s whole percents, a zero included', () => {
    for (const share of [0, 0.004]) {
      expect(headOf(costFixture({}, { limit: [{ runner: 'mac', share, unknown: 0 }] }))[0]).toBe(
        'меньше 1 % недельного лимита',
      );
    }
  });

  it('gives a floor when some jobs have no share or no cost', () => {
    const cost = costFixture({ missing: 1 }, { limit: [{ runner: 'mac', share: 0.034, unknown: 2 }] });
    const [headline, second] = headOf(cost);
    expect(headline).toMatch(/^не меньше ≈ 3,4 % недельного лимита/);
    expect(second).toBe('не меньше ≈ 12,40 $ по ценам API');
  });

  it('never adds the shares of two runners', () => {
    const cost = costFixture(
      {},
      {
        limit: [
          { runner: 'mac', share: 0.02, unknown: 0 },
          { runner: 'mini', share: 0.03, unknown: 1 },
        ],
      },
    );
    expect(headOf(cost)[0]).toBe('≈ 12,40 $ по ценам API');
    expect(viewOf(cost).breakdown?.limit?.rows.map((row) => [row.name, plain(row.value)])).toEqual([
      ['mac', '≈ 2 %'],
      ['mini', 'не меньше ≈ 3 %'],
    ]);
  });

  it('is unknown, never zero, when no ended job reported a cost', () => {
    const cost = costFixture({ usd: 0, jobs: 2, missing: 2 });
    expect(headOf(cost)[0]).toMatch(/^неизвестн/);
    expect(headOf(cost)[0]).not.toContain('0 $');
    expect(headOf(cost)[1]).toBe('');
  });

  it('says a running sum is not final, and nothing but a dash before the first job', () => {
    expect(headOf(costFixture({ running: 1 }))[0]).toContain('пока');
    expect(plain(viewOf(costFixture({ running: 1 })).breakdown?.notes[0])).toMatch(/^Идёт 1 запуск/);
    expect(viewOf(costFixture({ usd: 0, jobs: 0 }))).toEqual({
      headline: '—',
      second: null,
      summary: null,
      breakdown: null,
    });
  });

  it('says a run is going, not «0 $», while nothing has reported a cost', () => {
    const cost = costFixture({ usd: 0, jobs: 2, missing: 1, running: 1 });
    expect(headOf(cost)[0]).toBe('Идёт 1 запуск — суммы ещё растут');
  });

  it('gives floors for models and rework that may miss a cost, and names a removed runner’s share', () => {
    const cost = costFixture(
      { missing: 1 },
      {
        stages: [{ stage: 'rework', usd: 3.6, jobs: 3, missing: 1 }],
        limit: [{ runner: null, share: 0.004, unknown: 0 }],
      },
    );
    const view = viewOf(cost);
    expect(plain(view.summary)).toContain('на доработки не меньше 3,60 $');
    expect(view.breakdown?.models.map((row) => plain(row.value))[0]).toBe('не меньше 9,30 $');
    expect(view.breakdown?.limit?.rows.map((row) => [row.name, plain(row.value)])).toEqual([
      ['Удалённый раннер', 'меньше 1 %'],
    ]);
  });

  it('names the rework’s money for a task and its share for a sprint', () => {
    expect(plain(viewOf(costFixture()).summary)).toBe('7 запусков, из них на доработки 3,60 $');
    const sprint = costFixture({}, { sprint: { tasks: 5, top: [] } });
    expect(plain(viewOf(sprint).summary)).toContain('5 задач');
    expect(plain(viewOf(sprint).summary)).toContain('29 %');
  });

  it('shows a dash for a stage without a figure, a floor for a partial one, and rework even at none', () => {
    const cost = costFixture(
      { missing: 2 },
      {
        stages: [
          { stage: 'dev', usd: 10, jobs: 2, missing: 1 },
          { stage: 'qa', usd: 0, jobs: 1, missing: 1 },
          { stage: 'other', usd: 2.4, jobs: 1, missing: 0 },
        ],
      },
    );
    const stages = viewOf(cost).breakdown?.stages.map((row) => [row.key, plain(row.value)]);
    expect(stages).toEqual([
      ['dev', 'не меньше 10 $'],
      ['qa', '—'],
      ['rework', '0 $'],
      ['other', '2,40 $'],
    ]);
  });

  it('names a dated model as the settings do and shows an unlisted id as it is', () => {
    const cost = costFixture(
      {},
      {
        models: [
          { model: 'claude-haiku-4-5-20251001', usd: 1 },
          { model: 'claude-next-9', usd: 1 },
          { model: null, usd: 1 },
        ],
        unsplit: 3,
      },
    );
    const parts = viewOf(cost).breakdown;
    expect(parts?.models.map((row) => row.name)).toEqual([
      expect.stringMatching(/^Haiku/),
      'claude-next-9',
      'Модель неизвестна',
    ]);
    expect(plain(parts?.modelNote)).toMatch(/^3 запуска/);
  });

  it('marks partial token counts as floors, an unreported kind as a dash, and none at all as no rows', () => {
    const partial = costFixture(
      {},
      { tokens: { input: 1_300_000, output: null, cacheRead: 0, cacheWrite: 5 }, tokensMissing: 1 },
    );
    expect(viewOf(partial).breakdown?.tokens.map((row) => plain(row.value))).toEqual([
      'не меньше 1,3 млн',
      '—',
      'не меньше 0',
      'не меньше 5',
    ]);
    const none = costFixture(
      {},
      { tokens: { input: null, output: null, cacheRead: null, cacheWrite: null }, tokensMissing: 7 },
    );
    expect(viewOf(none).breakdown).toMatchObject({ tokens: [], tokenNote: null });
  });
});
