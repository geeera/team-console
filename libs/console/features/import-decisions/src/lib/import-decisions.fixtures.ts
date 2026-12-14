import { signal, type Provider } from '@angular/core';
import { DecisionLogApi } from '@console/entities/decision-log';
import { NoticesStore } from '@console/entities/notice';
import { ProjectsStore } from '@console/entities/project';
import {
  emptyDecisionImportStats,
  type DecisionImportDto,
  type DecisionImportStats,
  type ProjectDto,
} from '@shared/contracts';

/** Fixtures for the import screen's spec and stories: no HTTP, the runs answered from a map. */
export function importProjectFixture(slug: string, tracker?: 'console'): ProjectDto {
  return {
    slug,
    repo: `acme/${slug}`,
    displayName: slug.replace(/^./, (first) => first.toUpperCase()),
    routineId: null,
    addedAt: '2026-01-01T00:00:00.000Z',
    archivedAt: null,
    ...(tracker === undefined ? {} : { tracker }),
  };
}

export function importRunFixture(
  slug: string,
  patch: Partial<DecisionImportDto> = {},
  stats: Partial<DecisionImportStats> = {},
): DecisionImportDto {
  return {
    id: 1,
    project: slug,
    repo: `acme/${slug}`,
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

export const IMPORT_DONE_STATS: Partial<DecisionImportStats> = {
  pages: 3,
  read: 214,
  imported: 46,
  skipped: {
    ...emptyDecisionImportStats().skipped,
    'not-owner': 120,
    'no-command': 39,
    edited: 3,
    invalid: 2,
    duplicate: 4,
  },
  samples: {
    edited: [
      { issue: 101, commentId: 9001, day: '2026-11-14' },
      { issue: 140, commentId: 9002, day: '2026-11-02' },
      { issue: 212, commentId: 9003, day: '2026-10-21' },
    ],
    invalid: [
      { issue: 77, commentId: 9101, day: '2026-10-18' },
      { issue: 88, commentId: 9102, day: '2026-10-09' },
    ],
  },
};

export interface ImportScreenFixture {
  readonly owner?: boolean;
  readonly projects?: readonly ProjectDto[];
  readonly runs?: Readonly<Record<string, DecisionImportDto>>;
}

/** Providers that back the screen with `fixture`; a start answers a queued run. */
export function importScreenProviders(fixture: ImportScreenFixture = {}): Provider[] {
  const projects = fixture.projects ?? [
    importProjectFixture('team-console'),
    importProjectFixture('landing'),
    importProjectFixture('notes', 'console'),
  ];
  const runs = new Map(Object.entries(fixture.runs ?? {}));
  const api: Pick<DecisionLogApi, 'importStatusOf' | 'startImport' | 'stopImport'> = {
    importStatusOf: (slug) => Promise.resolve({ import: runs.get(slug) ?? null, ownerLogin: 'acme-owner' }),
    startImport: (slug) => {
      const run = importRunFixture(slug, { state: 'queued' });
      runs.set(slug, run);
      return Promise.resolve(run);
    },
    stopImport: (slug) => {
      const run = importRunFixture(slug, { state: 'failed', error: 'stopped' });
      runs.set(slug, run);
      return Promise.resolve(run);
    },
  };
  return [
    { provide: DecisionLogApi, useValue: api },
    {
      provide: ProjectsStore,
      useValue: { active: signal(projects), ready: () => Promise.resolve() },
    },
    {
      provide: NoticesStore,
      useValue: {
        status: signal(fixture.owner === false ? 'forbidden' : 'ready'),
        ready: () => Promise.resolve(),
      },
    },
  ];
}
