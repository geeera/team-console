import type { HistoryEntry } from '@console/entities/item';
import { jobFixture, queuedJobFixture } from '@console/entities/job';
import type { ActorDto } from '@shared/contracts';
import { assigneeOf } from './task-assignee';

const N = 7;

const entry = (actor: ActorDto, at: string): HistoryEntry => ({
  id: `e${at}`,
  at,
  actor,
  isOwner: actor.kind === 'owner',
  line: { kind: 'comment', text: 'x' },
});

const finished = (role: string, finishedAt: string, items = [N]) =>
  jobFixture({ role, items, state: 'finished', startedAt: '2026-11-11T09:00:00.000Z', finishedAt });

describe('assigneeOf', () => {
  it('names nobody when no role has touched the task', () => {
    expect(assigneeOf(N, [], [entry({ kind: 'owner', name: 'owner' }, '2026-11-11T10:00:00Z')])).toBeNull();
  });

  it('names the role a runner holds on the task now, as working', () => {
    const jobs = [finished('qa', '2026-11-12T09:00:00.000Z'), jobFixture({ role: 'dev', items: [N] })];
    expect(assigneeOf(N, jobs, [])).toEqual({ role: 'dev', isWorking: true });
  });

  it('counts a claimed job as working, the newest when several roles hold it', () => {
    const jobs = [
      jobFixture({ role: 'dev', items: [N], startedAt: '2026-11-11T09:00:00.000Z' }),
      jobFixture({
        role: 'reviewer',
        items: [N],
        state: 'claimed',
        startedAt: null,
        claimedAt: '2026-11-11T09:30:00.000Z',
      }),
    ];
    expect(assigneeOf(N, jobs, [])).toEqual({ role: 'reviewer', isWorking: true });
  });

  it('never counts a queued job: nobody has picked the task up yet', () => {
    expect(assigneeOf(N, [queuedJobFixture({ role: 'dev', items: [N] })], [])).toBeNull();
  });

  it('when idle, names the last role: the newer of a finished job and a History row', () => {
    const jobs = [finished('dev', '2026-11-11T12:00:00.000Z')];
    const history = [
      entry({ kind: 'job', name: 'pm' }, '2026-11-11T08:00:00.000Z'),
      entry({ kind: 'job', name: 'qa' }, '2026-11-11T13:00:00.000Z'),
    ];
    expect(assigneeOf(N, jobs, history)).toEqual({ role: 'qa', isWorking: false });
    expect(assigneeOf(N, [finished('dev', '2026-11-11T14:00:00.000Z')], history)).toEqual({
      role: 'dev',
      isWorking: false,
    });
  });

  it('ignores jobs on other tasks, unknown roles and rows by the owner, the system or an import', () => {
    const jobs = [jobFixture({ role: 'dev', items: [8] }), jobFixture({ role: 'stranger', items: [N] })];
    const history = [
      entry({ kind: 'owner', name: 'owner' }, '2026-11-11T15:00:00.000Z'),
      entry({ kind: 'import', name: 'qa' }, '2026-11-11T15:00:00.000Z'),
      entry({ kind: 'job', name: 'architect' }, '2026-11-11T09:00:00.000Z'),
    ];
    expect(assigneeOf(N, jobs, history)).toEqual({ role: 'architect', isWorking: false });
  });
});
