import { JOB_MODEL_USAGE_MAX, jobModelUsageOf } from './job-usage';

const tokens = { input: 10, output: 20, cacheRead: 300, cacheWrite: 0 };
const entry = { model: 'claude-opus-5-5', usd: 0.4, tokens };

describe('jobModelUsageOf (#1562)', () => {
  it('reads each model with its cost and token counts', () => {
    const second = { ...entry, model: 'claude-sonnet-5[1m]', usd: 0 };
    expect(jobModelUsageOf({ modelUsage: [entry, second] })).toEqual([entry, second]);
  });

  it('keeps a missing or malformed number unknown rather than zero', () => {
    expect(
      jobModelUsageOf({ modelUsage: [{ model: 'm', usd: -1, tokens: { input: 1.5, output: '2' } }] }),
    ).toEqual([
      { model: 'm', usd: null, tokens: { input: null, output: null, cacheRead: null, cacheWrite: null } },
    ]);
  });

  it.each([
    ['no metrics', null],
    ['a runner that reports none', { total_cost_usd: 1 }],
    ['an empty list', { modelUsage: [] }],
    ['no list', { modelUsage: { 'claude-opus-5-5': tokens } }],
    ['one malformed entry', { modelUsage: [entry, { model: 'claude-sonnet-5' }] }],
    ['a model that is no id', { modelUsage: [{ ...entry, model: '<b>opus</b>' }] }],
    ['the same model twice', { modelUsage: [entry, entry] }],
    [
      'more models than a job may report',
      {
        modelUsage: Array.from({ length: JOB_MODEL_USAGE_MAX + 1 }, (_, i) => ({
          ...entry,
          model: `m${String(i)}`,
        })),
      },
    ],
  ])('is unknown with %s', (_, metrics) => {
    expect(jobModelUsageOf(metrics)).toBeNull();
  });
});
