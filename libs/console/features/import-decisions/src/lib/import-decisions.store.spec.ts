import { HttpErrorResponse } from '@angular/common/http';
import { DestroyRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DecisionLogApi } from '@console/entities/decision-log';
import { ProjectsStore } from '@console/entities/project';
import { emptyDecisionImportStats, type DecisionImportDto, type ProjectDto } from '@shared/contracts';
import { DecisionImportStore, IMPORT_POLL_MS } from './import-decisions.store';

function project(slug: string, tracker?: 'console'): ProjectDto {
  return {
    slug,
    repo: `geeera/${slug}`,
    displayName: slug,
    routineId: null,
    addedAt: '2026-01-01T00:00:00.000Z',
    archivedAt: null,
    ...(tracker === undefined ? {} : { tracker }),
  };
}

function run(slug: string, state: DecisionImportDto['state']): DecisionImportDto {
  return {
    id: `run-${slug}`,
    project: slug,
    repo: `geeera/${slug}`,
    state,
    startedAt: '2026-12-14T09:00:00.000Z',
    updatedAt: '2026-12-14T09:00:00.000Z',
    finishedAt: null,
    notBefore: null,
    error: state === 'failed' ? 'stopped' : null,
    stats: { ...emptyDecisionImportStats(), read: 7 },
  };
}

class FakeDestroyRef implements DestroyRef {
  readonly destroyed = false;
  private readonly callbacks: (() => void)[] = [];
  onDestroy(callback: () => void): () => void {
    this.callbacks.push(callback);
    return () => undefined;
  }
  destroy(): void {
    this.callbacks.forEach((callback) => callback());
  }
}

describe('DecisionImportStore', () => {
  let api: {
    importOf: ReturnType<typeof vi.fn>;
    startImport: ReturnType<typeof vi.fn>;
    stopImport: ReturnType<typeof vi.fn>;
  };
  let store: DecisionImportStore;

  beforeEach(() => {
    vi.useFakeTimers();
    api = { importOf: vi.fn(), startImport: vi.fn(), stopImport: vi.fn() };
    const active = signal<readonly ProjectDto[]>([project('a'), project('b'), project('c', 'console')]);
    TestBed.configureTestingModule({
      providers: [
        { provide: DecisionLogApi, useValue: api },
        { provide: ProjectsStore, useValue: { active, ready: () => Promise.resolve() } },
      ],
    });
    store = TestBed.inject(DecisionImportStore);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads only the GitHub projects and starts at the start phase', async () => {
    api.importOf.mockResolvedValue(null);
    await store.load();
    expect(api.importOf.mock.calls.map(([slug]) => slug as string).sort()).toEqual(['a', 'b']);
    expect(store.status()).toBe('ready');
    expect(store.phase()).toBe('start');
    expect(store.isPending()).toBe(true);
  });

  it('a failed first read is an error; a failed later read keeps the runs', async () => {
    api.importOf.mockRejectedValue(new HttpErrorResponse({ status: 500 }));
    await store.load();
    expect(store.status()).toBe('error');
    api.importOf.mockImplementation((slug: string) =>
      Promise.resolve(slug === 'a' ? run('a', 'done') : null),
    );
    await store.load();
    api.importOf.mockRejectedValue(new HttpErrorResponse({ status: 0 }));
    await store.load();
    expect(store.status()).toBe('ready');
    expect(store.totals().read).toBe(7);
  });

  it('starts the picked projects and records each run', async () => {
    api.importOf.mockResolvedValue(null);
    await store.load();
    api.startImport.mockImplementation((slug: string) => Promise.resolve(run(slug, 'queued')));
    expect(await store.start(['a', 'b'])).toBe(true);
    expect(store.phase()).toBe('progress');
    expect(store.isLive()).toBe(true);
  });

  it('a refused start (409) says so and keeps the other projects started', async () => {
    api.importOf.mockResolvedValue(null);
    await store.load();
    api.startImport.mockImplementation((slug: string) =>
      slug === 'a'
        ? Promise.reject(new HttpErrorResponse({ status: 409 }))
        : Promise.resolve(run(slug, 'queued')),
    );
    expect(await store.start(['a', 'b'])).toBe(false);
    expect(store.actionFailure()).toBe('refused');
    expect(store.rows().find((row) => row.project.slug === 'b')).toMatchObject({ run: { state: 'queued' } });
  });

  it('stops only the live runs', async () => {
    api.importOf.mockImplementation((slug: string) =>
      Promise.resolve(slug === 'a' ? run('a', 'running') : run('b', 'done')),
    );
    await store.load();
    api.stopImport.mockResolvedValue(run('a', 'failed'));
    expect(await store.stopAll()).toBe(true);
    expect(api.stopImport).toHaveBeenCalledTimes(1);
    expect(api.stopImport).toHaveBeenCalledWith('a');
    expect(store.isLive()).toBe(false);
  });

  it('polls while a run is live and someone watches, and stops when the last watcher leaves', async () => {
    api.importOf.mockResolvedValue(run('a', 'running'));
    const destroyRef = new FakeDestroyRef();
    store.watch(destroyRef);
    await vi.advanceTimersByTimeAsync(0);
    expect(api.importOf).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(IMPORT_POLL_MS);
    expect(api.importOf).toHaveBeenCalledTimes(4);
    destroyRef.destroy();
    await vi.advanceTimersByTimeAsync(IMPORT_POLL_MS * 3);
    expect(api.importOf).toHaveBeenCalledTimes(4);
  });

  it('does not poll once every run finished', async () => {
    api.importOf.mockResolvedValue(run('a', 'done'));
    store.watch(new FakeDestroyRef());
    await vi.advanceTimersByTimeAsync(IMPORT_POLL_MS * 3);
    expect(api.importOf).toHaveBeenCalledTimes(2);
  });
});
