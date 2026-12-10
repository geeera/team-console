import type { JobDto, JobState } from '@shared/contracts';
import { jobWatchViewOf, type JobWatchChipState } from './job-watch.model';
import { jobWatchFixture, runJobFixture } from './orchestration.fixture';

const NOW = Date.parse('2026-12-02T15:00:00.000Z');
const LEASE_AHEAD = new Date(NOW + 60_000).toISOString();
const LEASE_BEHIND = new Date(NOW - 60_000).toISOString();

const held = (overrides: Partial<JobDto> = {}): JobDto =>
  runJobFixture({
    state: 'running',
    finishedAt: null,
    result: null,
    leaseUntil: LEASE_AHEAD,
    watch: jobWatchFixture(),
    ...overrides,
  });

const final = (metrics: Record<string, unknown> | null, state: JobState = 'finished'): JobDto =>
  runJobFixture({ state, result: metrics === null ? null : { summary: 'Готово.', metrics }, watch: null });

describe('jobWatchViewOf', () => {
  describe('a held job', () => {
    it('S16a shows the context line and no chip on ok', () => {
      expect(jobWatchViewOf(held(), NOW)).toEqual({
        kind: 'live',
        context: { used: 186_000, limit: 300_000, sessions: 1 },
        chip: null,
      });
    });

    it('carries the session count for «· сессия 2»', () => {
      const view = jobWatchViewOf(held({ watch: jobWatchFixture({ sessions: 2, restarts: 1 }) }), NOW);
      expect(view).toMatchObject({ kind: 'live', context: { sessions: 2 } });
    });

    it.each<[JobWatchChipState, string]>([
      ['near-limit', 'warning'],
      ['handoff', 'neutral'],
      ['restarting', 'neutral'],
      ['silent', 'warning'],
      ['nudged', 'warning'],
      ['escalated', 'danger'],
    ])('%s shows exactly one chip in the %s tone', (state, tone) => {
      const view = jobWatchViewOf(held({ watch: jobWatchFixture({ state }) }), NOW);
      expect(view).toMatchObject({
        kind: 'live',
        chip: { state, tone, key: `run.watch.state.${state}` },
      });
    });

    it('S17a silent carries the quiet time in ms', () => {
      const view = jobWatchViewOf(
        held({ watch: jobWatchFixture({ state: 'silent', silentForSeconds: 720 }) }),
        NOW,
      );
      expect(view).toMatchObject({ chip: { silentForMs: 720_000, nudges: null } });
    });

    it('S17b nudged carries the reminder count', () => {
      const view = jobWatchViewOf(held({ watch: jobWatchFixture({ state: 'nudged', nudges: 1 }) }), NOW);
      expect(view).toMatchObject({ chip: { nudges: 1, silentForMs: null } });
    });

    it('before the first reply shows the chip alone', () => {
      const view = jobWatchViewOf(
        held({ watch: jobWatchFixture({ state: 'near-limit', contextTokens: 0 }) }),
        NOW,
      );
      expect(view).toMatchObject({ kind: 'live', context: null, chip: { state: 'near-limit' } });
    });

    it('before the first reply with nothing to say shows nothing', () => {
      expect(jobWatchViewOf(held({ watch: jobWatchFixture({ contextTokens: 0 }) }), NOW)).toBeNull();
    });

    it('a zero limit hides the context text', () => {
      expect(jobWatchViewOf(held({ watch: jobWatchFixture({ contextLimit: 0 }) }), NOW)).toBeNull();
    });

    it('over the limit keeps the real numbers (the meter clamps)', () => {
      const view = jobWatchViewOf(held({ watch: jobWatchFixture({ contextTokens: 312_000 }) }), NOW);
      expect(view).toMatchObject({ context: { used: 312_000, limit: 300_000 } });
    });

    it('S11 a lapsed lease keeps the numbers and hides the chip', () => {
      const view = jobWatchViewOf(
        held({ leaseUntil: LEASE_BEHIND, watch: jobWatchFixture({ state: 'near-limit' }) }),
        NOW,
      );
      expect(view).toEqual({
        kind: 'live',
        context: { used: 186_000, limit: 300_000, sessions: 1 },
        chip: null,
      });
    });

    it('a claimed job reads its watch too', () => {
      expect(jobWatchViewOf(held({ state: 'claimed' }), NOW)).toMatchObject({ kind: 'live' });
    });

    it.each([
      ['absent', undefined],
      ['null', null],
    ])('watch %s shows nothing', (_name, watch) => {
      const job = held();
      const { watch: _dropped, ...rest } = job;
      expect(jobWatchViewOf(watch === undefined ? rest : { ...rest, watch }, NOW)).toBeNull();
    });

    it('a malformed watch shows nothing', () => {
      const watch = { ...jobWatchFixture(), contextTokens: -1 };
      expect(jobWatchViewOf(held({ watch }), NOW)).toBeNull();
    });
  });

  it('a queued job shows nothing, whatever its watch says', () => {
    expect(
      jobWatchViewOf(held({ state: 'queued', watch: jobWatchFixture({ state: 'near-limit' }) }), NOW),
    ).toBeNull();
  });

  describe('a final job', () => {
    it('S16e shows the counts after a restart and a reminder', () => {
      expect(jobWatchViewOf(final({ sessions: 2, restarts: 1, nudges: 1 }), NOW)).toEqual({
        kind: 'finished',
        counts: { sessions: 2, restarts: 1, nudges: 1 },
        isEscalated: false,
      });
    });

    it('S17d adds the escalated flag', () => {
      expect(
        jobWatchViewOf(final({ sessions: 2, restarts: 1, nudges: 1, stall: 'escalated' }), NOW),
      ).toMatchObject({ kind: 'finished', isEscalated: true });
    });

    it('escalated with one session and no reminder shows the chip alone', () => {
      expect(jobWatchViewOf(final({ stall: 'escalated' }, 'failed'), NOW)).toEqual({
        kind: 'finished',
        counts: null,
        isEscalated: true,
      });
    });

    it('a reminder alone is history', () => {
      expect(jobWatchViewOf(final({ nudges: 1, stall: 'nudged' }), NOW)).toEqual({
        kind: 'finished',
        counts: { sessions: 1, restarts: 0, nudges: 1 },
        isEscalated: false,
      });
    });

    it.each<[string, Record<string, unknown> | null]>([
      ['no result', null],
      ['no watcher metrics', { next: 'children' }],
      ['one session, no reminder', { sessions: 1, restarts: 0, nudges: 0 }],
      ['malformed counts', { sessions: 'two', nudges: -1, restarts: 1.5 }],
    ])('%s adds nothing', (_name, metrics) => {
      expect(jobWatchViewOf(final(metrics), NOW)).toBeNull();
    });

    it('ignores a watch left on the row', () => {
      const job = { ...final({ next: 'done' }), watch: jobWatchFixture({ state: 'near-limit' }) };
      expect(jobWatchViewOf(job, NOW)).toBeNull();
    });
  });
});
