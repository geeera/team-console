import { Component, ErrorHandler } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import type { DeviceStorage } from './device-storage';
import {
  CHUNK_RECOVERY_PLATFORM,
  CHUNK_RELOAD_MARK_KEY,
  isChunkLoadError,
  LAZY_CHUNK_RELOAD_MARK_KEY,
  LAZY_CHUNK_RELOAD_WINDOW_MS,
  RouteChunkRecovery,
  type ChunkRecoveryPlatform,
} from './route-chunk-recovery';

@Component({ template: '' })
class Screen {}

/** `sessionStorage` as it survives the full reloads these specs only simulate. */
class MemoryStorage implements DeviceStorage {
  readonly values = new Map<string, string>();
  isWritable = true;

  read(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  write(key: string, value: string): boolean {
    if (!this.isWritable) {
      return false;
    }
    this.values.set(key, value);
    return true;
  }
  remove(key: string): void {
    this.values.delete(key);
  }
}

const chunkFailure = (): TypeError =>
  new TypeError('Failed to fetch dynamically imported module: https://tc.test/chunk-next-Jd5Ozh62.js');

describe('isChunkLoadError', () => {
  it.each([
    ['Chromium', new TypeError('Failed to fetch dynamically imported module: https://tc.test/chunk-a.js')],
    ['WebKit', new TypeError('Importing a module script failed.')],
    ['Firefox', new TypeError('error loading dynamically imported module: https://tc.test/chunk-a.js')],
    ['a chunk loader', Object.assign(new Error('Loading chunk 42 failed.'), { name: 'ChunkLoadError' })],
  ])('recognises a failed import in %s', (_engine, error) => {
    expect(isChunkLoadError(error)).toBe(true);
  });

  it('leaves other errors to the error handler', () => {
    expect(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'id')"))).toBe(false);
    expect(isChunkLoadError('Failed to fetch dynamically imported module')).toBe(false);
  });
});

describe('RouteChunkRecovery', () => {
  let storage: MemoryStorage;
  let load: ReturnType<typeof vi.fn<(url: string) => void>>;
  let overview: () => Promise<typeof Screen>;

  /** One app start, as after a full page load: a fresh injector over the storage the tab keeps. */
  async function startAt(url: string): Promise<{ router: Router; recovery: RouteChunkRecovery }> {
    TestBed.resetTestingModule();
    const platform: ChunkRecoveryPlatform = { storage, load };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'overview', loadComponent: () => overview() },
          { path: 'settings', component: Screen },
        ]),
        { provide: CHUNK_RECOVERY_PLATFORM, useValue: platform },
        // The router reports a failed navigation to the error handler as well; the console keeps it, the spec doesn't.
        { provide: ErrorHandler, useValue: { handleError: () => undefined } },
      ],
    });
    const recovery = TestBed.inject(RouteChunkRecovery);
    recovery.start();
    const router = TestBed.inject(Router);
    await router.navigateByUrl(url).catch(() => false);
    return { router, recovery };
  }

  beforeEach(() => {
    storage = new MemoryStorage();
    load = vi.fn<(url: string) => void>();
    overview = () => Promise.reject(chunkFailure());
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads a screen whose chunk failed once more, as a full page, and marks the tab', async () => {
    const { recovery } = await startAt('/overview');

    expect(load).toHaveBeenCalledExactlyOnceWith('/overview');
    expect(storage.read(CHUNK_RELOAD_MARK_KEY)).toBe('/overview');
    expect(recovery.failed()).toBe(false);
  });

  it('does not reload a second time when the reloaded page fails too, and shows the error state', async () => {
    await startAt('/overview');
    load.mockClear();

    const { recovery } = await startAt('/overview');

    expect(load).not.toHaveBeenCalled();
    expect(recovery.failed()).toBe(true);
    expect(console.error).toHaveBeenCalledWith(
      '[chunks] a screen did not load after a reload; showing the error state',
      '/overview',
    );
  });

  it('reloads the failed screen from the error state on request, keeping the mark so it cannot loop', async () => {
    storage.write(CHUNK_RELOAD_MARK_KEY, '/overview');
    const { recovery } = await startAt('/overview');

    recovery.reload();

    expect(load).toHaveBeenCalledExactlyOnceWith('/overview');
    expect(storage.read(CHUNK_RELOAD_MARK_KEY)).toBe('/overview');
  });

  it('clears the mark and the error state once a screen opens, so a later failure reloads again', async () => {
    const first = await startAt('/overview');
    load.mockClear();
    overview = () => Promise.resolve(Screen);

    await first.router.navigateByUrl('/settings');

    expect(storage.read(CHUNK_RELOAD_MARK_KEY)).toBeNull();
    overview = () => Promise.reject(chunkFailure());
    await first.router.navigateByUrl('/overview').catch(() => false);
    expect(load).toHaveBeenCalledExactlyOnceWith('/overview');
  });

  it('recovers on the reload: the screen opens and the mark is gone', async () => {
    await startAt('/overview');
    overview = () => Promise.resolve(Screen);

    const { router, recovery } = await startAt('/overview');

    expect(router.url).toBe('/overview');
    expect(recovery.failed()).toBe(false);
    expect(storage.read(CHUNK_RELOAD_MARK_KEY)).toBeNull();
  });

  it('shows the error state at once where the tab cannot keep the mark, rather than risk a loop', async () => {
    storage.isWritable = false;

    const { recovery } = await startAt('/overview');

    expect(load).not.toHaveBeenCalled();
    expect(recovery.failed()).toBe(true);
  });

  it('leaves a screen whose own code threw to the error handler', async () => {
    overview = () => Promise.reject(new TypeError('boom'));

    const { recovery } = await startAt('/overview');

    expect(load).not.toHaveBeenCalled();
    expect(recovery.failed()).toBe(false);
    expect(storage.read(CHUNK_RELOAD_MARK_KEY)).toBeNull();
  });

  describe('a control whose chunk failed (#1519)', () => {
    const controlChunkFailure = (): TypeError =>
      new TypeError('Failed to fetch dynamically imported module: https://tc.test/chunk-menu-Ab12Cd34.js');

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-18T10:00:00Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('loads the current screen afresh once, since Chromium never retries that import in place', async () => {
      const { recovery } = await startAt('/settings');

      recovery.lazyChunkFailed(controlChunkFailure());

      expect(load).toHaveBeenCalledExactlyOnceWith('/settings');
      expect(storage.read(LAZY_CHUNK_RELOAD_MARK_KEY)).toBe(String(Date.now()));
      expect(recovery.failed()).toBe(false);
    });

    it('shows the error state instead of a second reload when the fresh page fails too', async () => {
      const first = await startAt('/settings');
      first.recovery.lazyChunkFailed(controlChunkFailure());
      load.mockClear();
      vi.setSystemTime(Date.now() + 1000);

      const { recovery } = await startAt('/settings');
      recovery.lazyChunkFailed(controlChunkFailure());

      expect(load).not.toHaveBeenCalled();
      expect(recovery.failed()).toBe(true);

      recovery.reload();
      expect(load).toHaveBeenCalledExactlyOnceWith('/settings');
    });

    it('keeps the mark when the screen opens, so the reload it caused cannot clear its own guard', async () => {
      storage.write(LAZY_CHUNK_RELOAD_MARK_KEY, String(Date.now()));

      const { recovery } = await startAt('/settings');

      expect(storage.read(LAZY_CHUNK_RELOAD_MARK_KEY)).toBe(String(Date.now()));
      recovery.lazyChunkFailed(controlChunkFailure());
      expect(load).not.toHaveBeenCalled();
      expect(recovery.failed()).toBe(true);
    });

    it('reloads again once the window has passed', async () => {
      storage.write(LAZY_CHUNK_RELOAD_MARK_KEY, String(Date.now() - LAZY_CHUNK_RELOAD_WINDOW_MS));
      const { recovery } = await startAt('/settings');

      recovery.lazyChunkFailed(controlChunkFailure());

      expect(load).toHaveBeenCalledExactlyOnceWith('/settings');
    });

    it('shows the error state at once where the tab cannot keep the mark', async () => {
      const { recovery } = await startAt('/settings');
      storage.isWritable = false;

      recovery.lazyChunkFailed(controlChunkFailure());

      expect(load).not.toHaveBeenCalled();
      expect(recovery.failed()).toBe(true);
    });

    it('leaves any other error to the caller’s error handler', async () => {
      const { recovery } = await startAt('/settings');

      recovery.lazyChunkFailed(new TypeError("Cannot read properties of undefined (reading 'id')"));

      expect(load).not.toHaveBeenCalled();
      expect(recovery.failed()).toBe(false);
      expect(storage.read(LAZY_CHUNK_RELOAD_MARK_KEY)).toBeNull();
    });
  });
});
