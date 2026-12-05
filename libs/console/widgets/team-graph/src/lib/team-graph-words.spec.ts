import { TestBed } from '@angular/core/testing';
import { ApplicationInitStatus } from '@angular/core';
import { teamGraphFixture, teamGraphViewOf } from '@console/entities/team-graph';
import { provideConsoleI18n, TranslocoService } from '@console/shared/i18n';
import { resolveTeamConfig } from '@shared/contracts';
import { elapsedOf, nodeLabelOf, type Translate } from './team-graph-words';

describe('team graph words', () => {
  let t: Translate;

  beforeEach(async () => {
    TestBed.configureTestingModule({ providers: [provideConsoleI18n()] });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const transloco = TestBed.inject(TranslocoService);
    t = (key, params) => transloco.translate(key, params);
  });

  it('names a node with its state, its tiers, its load and the stages after it', () => {
    const config = resolveTeamConfig(
      {
        schema: 'team-config/v1',
        roles: {
          dev: { model: 'claude-sonnet-5', max_parallel: 2 },
          'dev-light': { model: 'claude-haiku-4-5-20251001', max_parallel: 1 },
          'dev-heavy': { enabled: false },
        },
      },
      { revision: 1, accessSource: 'subscription' },
    );
    const graph = teamGraphFixture({ roles: { dev: { running: 2, queued: 1, items: [1, 2, 3] } } });
    const view = teamGraphViewOf({
      graph,
      config,
      run: { phase: 'running', step: 3, maxSteps: 20, waitsForOwner: false },
    });
    const developers = view.nodes.find((node) => node.id === 'developers');
    if (developers === undefined) {
      throw new Error('no developers node');
    }
    expect(nodeLabelOf(t, developers)).toBe(
      'Разработчики: в работе 2 · в очереди 1. обычные Sonnet 5, простые Haiku 4.5, сложные выключена. ' +
        'загрузка 2 из 3. Дальше: QA, Ревью, Безопасность.',
    );
    const merge = view.nodes.find((node) => node.id === 'merge');
    expect(merge === undefined ? '' : nodeLabelOf(t, merge)).toBe('Слияние: свободна. влито сегодня: 0.');
  });

  it('says a stage’s failures, notes and last verdict in its name', () => {
    const graph = teamGraphFixture({
      roles: { qa: { running: 1, failed: 1, lost: 2 } },
      gates: { qa: { lastVerdict: 'CHANGES REQUESTED', lastAt: '2026-12-03T09:00:00.000Z' } },
    });
    const view = teamGraphViewOf({
      graph,
      config: null,
      run: { phase: 'running', step: 3, maxSteps: 20, waitsForOwner: false },
    });
    const qa = view.nodes.find((node) => node.id === 'qa');
    expect(qa === undefined ? '' : nodeLabelOf(t, qa)).toBe(
      'QA: в работе 1, сбой 1, потеряно 2. нужны правки. Дальше: Слияние.',
    );
  });

  it('says how long the run has gone, or nothing before it started', () => {
    const start = '2026-12-03T10:00:00.000Z';
    expect(elapsedOf(t, start, Date.parse(start) + 72 * 60_000)).toBe('идёт 1 ч 12 мин');
    expect(elapsedOf(t, start, Date.parse(start) + 5 * 60_000)).toBe('идёт 5 мин');
    expect(elapsedOf(t, null, Date.now())).toBeNull();
    expect(elapsedOf(t, start, 0)).toBeNull();
  });
});
