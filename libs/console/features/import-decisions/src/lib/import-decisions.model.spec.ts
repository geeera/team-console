import {
  emptyDecisionImportStats,
  type DecisionImportDto,
  type DecisionImportStats,
  type ProjectDto,
} from '@shared/contracts';
import {
  importPhaseOf,
  importRowsOf,
  importTotalsOf,
  isImportPending,
  rowStateOf,
  sampleLinkOf,
  sampleLinksOf,
  skippedGroupsOf,
  stopReasonKeyOf,
} from './import-decisions.model';

const NOW = new Date('2026-12-14T10:00:00.000Z');

function project(slug: string, tracker?: 'github' | 'console'): ProjectDto {
  return {
    slug,
    repo: `geeera/${slug}`,
    displayName: slug.toUpperCase(),
    routineId: null,
    addedAt: '2026-01-01T00:00:00.000Z',
    archivedAt: null,
    ...(tracker === undefined ? {} : { tracker }),
  };
}

function run(
  slug: string,
  patch: Partial<DecisionImportDto> = {},
  stats: Partial<DecisionImportStats> = {},
): DecisionImportDto {
  return {
    id: 1,
    project: slug,
    repo: `geeera/${slug}`,
    state: 'running',
    startedAt: '2026-12-14T09:00:00.000Z',
    updatedAt: '2026-12-14T09:55:00.000Z',
    finishedAt: null,
    notBefore: null,
    error: null,
    ...patch,
    stats: { ...emptyDecisionImportStats(), ...stats },
  };
}

describe('importRowsOf', () => {
  it('sorts by name and keeps console-tracker projects as rows without a run', () => {
    const rows = importRowsOf(
      [project('zeta'), project('alpha', 'console'), project('beta', 'github')],
      new Map([['zeta', run('zeta')]]),
    );
    expect(rows.map((row) => [row.project.slug, row.kind])).toEqual([
      ['alpha', 'console'],
      ['beta', 'github'],
      ['zeta', 'github'],
    ]);
    expect(rows[2]).toMatchObject({ kind: 'github', run: { project: 'zeta' } });
  });
});

describe('rowStateOf', () => {
  it.each([
    [null, 'none'],
    [run('a', { state: 'queued' }), 'queued'],
    [run('a'), 'reading'],
    [run('a', { notBefore: '2026-12-14T10:02:00.000Z' }), 'paused'],
    [run('a', { notBefore: '2026-12-14T09:58:00.000Z' }), 'reading'],
    [run('a', { state: 'done' }), 'done'],
    [run('a', { state: 'failed', error: 'stopped' }), 'stopped'],
  ] as const)('%# reads as %s', (value, state) => {
    expect(rowStateOf(value, NOW)).toBe(state);
  });
});

describe('the phase, the pending flag and the totals', () => {
  const projects = [project('a'), project('b'), project('c', 'console')];

  it('starts while no GitHub project has a run, and the import is pending', () => {
    const rows = importRowsOf(projects, new Map());
    expect(importPhaseOf(rows)).toBe('start');
    expect(isImportPending(rows)).toBe(true);
  });

  it('shows progress while a run is live or stopped, done once every run is done', () => {
    const live = importRowsOf(projects, new Map([['a', run('a')]]));
    expect(importPhaseOf(live)).toBe('progress');
    const stopped = importRowsOf(
      projects,
      new Map([['a', run('a', { state: 'failed', error: 'no-access' })]]),
    );
    expect(importPhaseOf(stopped)).toBe('progress');
    const done = importRowsOf(projects, new Map([['a', run('a', { state: 'done' })]]));
    expect(importPhaseOf(done)).toBe('done');
  });

  it('is no longer pending once one GitHub project was imported', () => {
    const rows = importRowsOf(projects, new Map([['b', run('b', { state: 'done' })]]));
    expect(isImportPending(rows)).toBe(false);
  });

  it('is never pending without a GitHub project', () => {
    expect(isImportPending(importRowsOf([project('c', 'console')], new Map()))).toBe(false);
  });

  it('adds read, imported and every skipped reason across the runs', () => {
    const skipped = { ...emptyDecisionImportStats().skipped, 'not-owner': 3, edited: 1 };
    const rows = importRowsOf(
      projects,
      new Map([
        ['a', run('a', {}, { read: 10, imported: 4, skipped })],
        ['b', run('b', {}, { read: 5, imported: 1, skipped: { ...skipped, edited: 0, duplicate: 2 } })],
      ]),
    );
    expect(importTotalsOf(rows)).toEqual({ read: 15, imported: 5, skipped: 9 });
  });
});

describe('skippedGroupsOf', () => {
  it('folds both duplicate reasons into one row and drops empty reasons', () => {
    const stats: DecisionImportStats = {
      ...emptyDecisionImportStats(),
      skipped: {
        ...emptyDecisionImportStats().skipped,
        duplicate: 1,
        'duplicate-revision': 2,
        'no-command': 4,
      },
    };
    expect(skippedGroupsOf([stats, stats])).toEqual([
      { key: 'notAnswer', count: 8 },
      { key: 'duplicate', count: 6 },
    ]);
  });
});

describe('sample links', () => {
  const sample = { issue: 12, commentId: 345, day: '2026-11-14' };

  it('links a skipped comment on GitHub by its item key and day', () => {
    expect(sampleLinkOf('geeera/team-console', null, sample)).toEqual({
      key: '#12',
      day: '2026-11-14',
      repo: 'geeera/team-console',
      href: 'https://github.com/geeera/team-console/issues/12#issuecomment-345',
    });
  });

  it('keys the item by the project prefix when it has one', () => {
    expect(sampleLinkOf('geeera/team-console', 'TC', sample)?.key).toBe('TC-12');
  });

  it('refuses a repository name that is not owner/name', () => {
    expect(sampleLinkOf('../evil', null, sample)).toBeNull();
    expect(sampleLinkOf('a/b/c', null, sample)).toBeNull();
  });

  it('collects the samples of one reason across projects, up to the cap', () => {
    const edited = Array.from({ length: 30 }, (_, n) => ({
      issue: n + 1,
      commentId: n + 100,
      day: '2026-11-01',
    }));
    const rows = importRowsOf(
      [project('a'), project('b')],
      new Map([
        ['a', run('a', {}, { samples: { edited, invalid: [] } })],
        [
          'b',
          run('b', {}, { samples: { edited, invalid: [{ issue: 9, commentId: 9, day: '2026-10-21' }] } }),
        ],
      ]),
    );
    expect(sampleLinksOf(rows, 'edited')).toHaveLength(50);
    expect(sampleLinksOf(rows, 'invalid').map((link) => [link.key, link.repo])).toEqual([['#9', 'geeera/b']]);
  });
});

describe('stopReasonKeyOf', () => {
  it.each([
    ['no-access', 'decisions.import.reason.noAccess'],
    ['owner-not-connected', 'decisions.import.reason.notConnected'],
    ['stopped', 'decisions.import.reason.stopped'],
    ['github', 'decisions.import.reason.github'],
    ['internal', 'decisions.import.reason.internal'],
    [null, 'decisions.import.reason.github'],
  ] as const)('%s → %s', (error, key) => {
    expect(stopReasonKeyOf(error)).toBe(key);
  });
});
