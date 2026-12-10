import type { JobKind } from '@shared/contracts';
import { RUN_NOW_ORCHESTRATOR_KINDS, STALLED_JOB_WINDOW_MS, stalledJobOf } from './stalled-jobs';

// #1320 S2 (owner decision D4): which job is a Needs-you `stalledJob` row. The D1 read and the route are proven end to
// end in apps/api (needs-you-stall.spec.ts).

const NOW = new Date('2026-12-10T12:00:00.000Z');
const ESCALATED = { summary: 'Waiting for CI.', metrics: { stall: 'escalated', nudges: 2 }, acted: false };

const job = (
  overrides: Partial<{ kind: JobKind; finishedAt: string | null; result: Record<string, unknown> | null }>,
) => ({
  id: '01M6YSNJ00000000000000J001',
  kind: 'slot-dev' as JobKind,
  finishedAt: '2026-12-10T11:00:00.000Z',
  result: ESCALATED as Record<string, unknown> | null,
  ...overrides,
});

describe('stalledJobOf', () => {
  it('is the row of an escalated Run-now orchestrator job', () => {
    expect(stalledJobOf(job({}), NOW)).toEqual({
      jobId: '01M6YSNJ00000000000000J001',
      kind: 'slot-dev',
      nudges: 2,
      since: '2026-12-10T11:00:00.000Z',
    });
  });

  it('covers slot-*, burn and kickoff, never a console run’s step or another role', () => {
    expect([...RUN_NOW_ORCHESTRATOR_KINDS].sort()).toEqual([
      'burn',
      'kickoff',
      'slot-dev',
      'slot-pm',
      'slot-qa',
    ]);
    for (const kind of ['orchestrate', 'task', 'review', 'chat'] as const) {
      expect(stalledJobOf(job({ kind }), NOW)).toBeNull();
    }
  });

  it.each<[string, Parameters<typeof job>[0]]>([
    ['a job that was only nudged', { result: { metrics: { stall: 'nudged', nudges: 1 } } }],
    ['a job the watcher never acted on', { result: { metrics: { exitCode: 0 } } }],
    ['a job with no result', { result: null }],
    ['a job not ended', { finishedAt: null }],
    [
      'a job ended more than 24 hours ago',
      { finishedAt: new Date(NOW.getTime() - STALLED_JOB_WINDOW_MS - 1).toISOString() },
    ],
    ['a job with an unreadable end', { finishedAt: 'yesterday' }],
  ])('is no row for %s', (_label, overrides) => {
    expect(stalledJobOf(job(overrides), NOW)).toBeNull();
  });

  it('keeps a job ended exactly 24 hours ago', () => {
    const finishedAt = new Date(NOW.getTime() - STALLED_JOB_WINDOW_MS).toISOString();
    expect(stalledJobOf(job({ finishedAt }), NOW)).toMatchObject({ since: finishedAt });
  });
});
