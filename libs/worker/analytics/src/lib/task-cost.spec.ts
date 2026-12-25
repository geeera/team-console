import type { JobModelUsage, TokenCounts } from '@shared/contracts';
import type { TaskCostFacts, TaskCostJob } from '@worker/db';
import { sum } from './stats';
import { costStagesOf } from './cost-stages';
import { centsAddingUp, taskCostOf } from './task-cost';

const NO_TOKENS: TokenCounts = { input: null, output: null, cacheRead: null, cacheWrite: null };
const HEAD_1 = 'a'.repeat(40);
const HEAD_2 = 'b'.repeat(40);

let seeded = 0;
function job(over: Partial<TaskCostJob>): TaskCostJob {
  seeded += 1;
  return {
    id: String(seeded).padStart(4, '0'),
    kind: 'task',
    role: 'dev',
    state: 'finished',
    createdAt: `2026-12-01T10:${String(seeded % 60).padStart(2, '0')}:00.000Z`,
    item: 7,
    pr: null,
    headSha: null,
    cost: 1,
    usage: null,
    mainTokens: NO_TOKENS,
    configuredModel: 'opus',
    runnerId: 'r1',
    runnerName: 'mac',
    limitShare: null,
    ...over,
  };
}
const review = (role: string, headSha: string, over: Partial<TaskCostJob> = {}): TaskCostJob =>
  job({ kind: 'review', role, pr: 41, headSha, ...over });
const usage = (model: string, usd: number | null, count: number | null = 10): JobModelUsage => ({
  model,
  usd,
  tokens: { input: count, output: 1, cacheRead: 100, cacheWrite: 0 },
});
const factsOf = (jobs: readonly TaskCostJob[], over: Partial<TaskCostFacts> = {}): TaskCostFacts => ({
  accessSource: 'subscription',
  keyPrefix: 'TC',
  titles: new Map([[7, 'Pay an invoice']]),
  jobs,
  ...over,
});
const detailOf = (jobs: readonly TaskCostJob[]) => {
  const { detail } = taskCostOf(factsOf(jobs), 'item');
  if (detail === null) {
    throw new Error('a task has a detail');
  }
  return detail;
};

describe('costStagesOf (#1562)', () => {
  const stageOf = (jobs: readonly TaskCostJob[]) => {
    const stages = costStagesOf(jobs);
    return jobs.map((entry) => stages.get(entry.id));
  };

  it('puts a first build in development and a job on an existing pull request in rework', () => {
    expect(stageOf([job({}), job({ pr: 41 })])).toEqual(['dev', 'rework']);
  });

  it('counts a gate’s first head as the gate’s own cost and its later heads as rework', () => {
    expect(
      stageOf([
        review('qa', HEAD_1),
        review('reviewer', HEAD_1),
        review('qa', HEAD_2),
        // Security first looked after the return: it had to run once anyway.
        review('security', HEAD_2),
      ]),
    ).toEqual(['qa', 'review', 'rework', 'security']);
  });

  it('keeps a retry on the same head in the gate’s stage, and judges each pull request on its own', () => {
    expect(
      stageOf([
        review('qa', HEAD_1, { state: 'lost', cost: null }),
        review('qa', HEAD_1),
        review('qa', HEAD_2, { pr: 42 }),
      ]),
    ).toEqual(['qa', 'qa', 'qa']);
  });

  it('judges the first head by time, whatever order the rows come in', () => {
    const first = review('qa', HEAD_1, { createdAt: '2026-12-01T08:00:00.000Z' });
    const second = review('qa', HEAD_2, { createdAt: '2026-12-01T09:00:00.000Z' });
    expect(stageOf([second, first])).toEqual(['rework', 'qa']);
  });

  it('leaves every other job of the task under other', () => {
    expect(stageOf([job({ kind: 'design-revision', role: 'ui-designer' })])).toEqual(['other']);
  });
});

describe('centsAddingUp (#1562)', () => {
  it.each([
    [[1 / 3, 1 / 3, 1 / 3], 1],
    [[0.005, 0.005, 0.005], 0.015],
    [[0.29, 0.57, 1.13], 1.99],
    [[], 0],
  ])('rounds %j to cents that add up to %d', (parts, total) => {
    const cents = centsAddingUp(parts, total).map((value) => Math.round(value * 100));
    expect(sum(cents)).toBe(Math.round(total * 100));
  });
});

describe('taskCostOf (#1562)', () => {
  it('splits a task into stages and models that each add up to its total', () => {
    const cost = taskCostOf(
      factsOf([
        job({ cost: 1.111, usage: [usage('opus', 0.8), usage('haiku', 0.2)] }),
        review('qa', HEAD_1, { cost: 0.333 }),
        review('reviewer', HEAD_1, { cost: 0.333, configuredModel: 'sonnet' }),
        review('security', HEAD_1, { cost: 0.333 }),
        job({ pr: 41, cost: 0.555 }),
        job({ kind: 'design-revision', role: 'ui-designer', cost: 0.1, configuredModel: null }),
      ]),
      'item',
    );
    expect(cost).toMatchObject({ usd: 2.77, jobs: 6, missing: 0, running: 0, pricing: 'api-estimate' });
    expect(cost.detail?.stages.map((row) => row.stage)).toEqual([
      'dev',
      'qa',
      'review',
      'security',
      'rework',
      'other',
    ]);
    const cents = (rows: readonly { readonly usd: number }[] = []) =>
      sum(rows.map((row) => Math.round(row.usd * 100)));
    expect(cents(cost.detail?.stages)).toBe(277);
    expect(cents(cost.detail?.models)).toBe(277);
    expect(cost.detail?.models.map((row) => row.model)).toEqual(['opus', 'sonnet', 'haiku', null]);
    expect(cost.detail?.unsplit).toBe(5);
    expect(cost.detail?.sprint).toBeNull();
  });

  it('counts a split with an unpriced model as no split', () => {
    const detail = detailOf([job({ cost: 2, usage: [usage('opus', 1), usage('haiku', null)] })]);
    expect(detail.models).toEqual([{ model: 'opus', usd: 2 }]);
    expect(detail.unsplit).toBe(1);
  });

  it('counts an ended job without a cost as missing, a running one as running', () => {
    const cost = taskCostOf(
      factsOf([job({ state: 'lost', cost: null }), job({ state: 'running', cost: null }), job({ cost: 3 })]),
      'item',
    );
    expect(cost).toMatchObject({ usd: 3, jobs: 3, missing: 1, running: 1 });
    expect(cost.detail?.stages).toEqual([{ stage: 'dev', usd: 3, jobs: 3, missing: 1 }]);
    expect(cost.detail?.tokensMissing).toBe(2);
  });

  it('adds up tokens by type and says how many jobs reported them only in part', () => {
    const detail = detailOf([
      job({ usage: [usage('opus', 1, 10), usage('haiku', 1, 5)] }),
      // An older runner: the main loop's counts, without subagents.
      job({ mainTokens: { input: 100, output: 2, cacheRead: null, cacheWrite: null } }),
      job({ usage: [usage('opus', 1, null)] }),
    ]);
    expect(detail.tokens).toEqual({ input: 115, output: 5, cacheRead: 300, cacheWrite: 0 });
    expect(detail.tokensMissing).toBe(2);
  });

  it('leaves tokens unknown, not zero, when no job reported any', () => {
    expect(detailOf([job({})])).toMatchObject({ tokens: NO_TOKENS, tokensMissing: 1 });
  });

  it('sums the weekly limit by runner and counts the ended jobs whose share is unknown', () => {
    const detail = detailOf([
      job({ limitShare: 0.01 }),
      job({ limitShare: 0.02 }),
      job({}),
      job({ state: 'running', cost: null }),
      job({ runnerId: 'r2', limitShare: 0.05 }),
      job({ runnerId: null, runnerName: null, state: 'lost', cost: null }),
    ]);
    expect(detail.limit).toEqual([
      { runner: 'mac', share: 0.05, unknown: 0 },
      { runner: 'mac', share: 0.03, unknown: 1 },
      { runner: null, share: null, unknown: 1 },
    ]);
  });

  it('names a sprint’s dearest tasks and counts the ones with a job', () => {
    const jobs = [1, 2, 3, 4].map((cost) => job({ item: cost, cost }));
    const cost = taskCostOf(
      factsOf([...jobs, job({ item: 4, state: 'lost', cost: null }), job({ item: 9, cost: null })], {
        titles: new Map([[4, 'Dearest']]),
      }),
      'sprint',
    );
    expect(cost.detail?.sprint).toEqual({
      tasks: 5,
      top: [
        { number: 4, key: 'TC-4', title: 'Dearest', usd: 4, missing: 1 },
        { number: 3, key: 'TC-3', title: '', usd: 3, missing: 0 },
        { number: 2, key: 'TC-2', title: '', usd: 2, missing: 0 },
      ],
    });
  });

  it('reads a task with no job as no job, and an API-key project as money paid', () => {
    expect(taskCostOf(factsOf([], { accessSource: 'api_key' }), 'item')).toEqual({
      usd: 0,
      jobs: 0,
      missing: 0,
      running: 0,
      byFamily: { build: 0, check: 0 },
      pricing: 'api',
      detail: {
        stages: [],
        models: [],
        unsplit: 0,
        tokens: NO_TOKENS,
        tokensMissing: 0,
        limit: null,
        sprint: null,
      },
    });
  });
});
