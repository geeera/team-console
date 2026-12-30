import { DOCUMENT, LocationStrategy, PlatformLocation } from '@angular/common';
import { MockLocationStrategy, MockPlatformLocation } from '@angular/common/testing';
import { Component, ErrorHandler } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import type { DeviceStorage } from './device-storage';
import {
  CHUNK_RECOVERY_PLATFORM,
  CHUNK_RELOAD_MARK_KEY,
  CHUNK_RELOADS_MAX,
  FIRST_SCREEN_WAIT_MS,
  isChunkLoadError,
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
  keys(): string[] {
    return [...this.values.keys()];
  }
}

/** The browser's address bar and history, counting the entries an app adds. */
class RecordingPlatformLocation extends MockPlatformLocation {
  pushedEntries = 0;

  override pushState(state: unknown, title: string, newUrl: string): void {
    this.pushedEntries += 1;
    super.pushState(state, title, newUrl);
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

/** The mark of a tab whose automatic reloads are used up. */
const SPENT = String(CHUNK_RELOADS_MAX);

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
    expect(storage.read(CHUNK_RELOAD_MARK_KEY)).toBe('1');
    expect(recovery.failed()).toBe(false);
  });

  it('gives the reloaded page one last reload, then shows the error state instead of a loop', async () => {
    const second = await startAt('/overview').then(() => startAt('/overview'));

    expect(load.mock.calls).toEqual([['/overview'], ['/overview']]);
    expect(second.recovery.failed()).toBe(false);

    const third = await startAt('/overview');

    expect(load).toHaveBeenCalledTimes(CHUNK_RELOADS_MAX);
    expect(third.recovery.failed()).toBe(true);
    expect(console.error).toHaveBeenCalledWith(
      '[chunks] a screen did not load after its reloads; showing the error state',
      '/overview',
    );
  });

  it('takes the mark of an older build, a URL, for the one reload that build made', async () => {
    storage.write(CHUNK_RELOAD_MARK_KEY, '/overview');

    await startAt('/overview');
    expect(load).toHaveBeenCalledTimes(1);

    const { recovery } = await startAt('/overview');
    expect(load).toHaveBeenCalledTimes(1);
    expect(recovery.failed()).toBe(true);
  });

  it('reloads the failed screen from the error state on request, keeping the mark so it cannot loop', async () => {
    storage.write(CHUNK_RELOAD_MARK_KEY, SPENT);
    const { recovery } = await startAt('/overview');

    recovery.reload();

    expect(load).toHaveBeenCalledExactlyOnceWith('/overview');
    expect(storage.read(CHUNK_RELOAD_MARK_KEY)).toBe(SPENT);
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

  describe('what waits for the first screen (#1316)', () => {
    /** Whether the background may load by now. */
    async function isSettled(recovery: RouteChunkRecovery): Promise<boolean> {
      const settled = vi.fn();
      void recovery.firstScreenSettled().then(settled);
      await Promise.resolve();
      await Promise.resolve();
      return settled.mock.calls.length > 0;
    }

    it('goes on once a screen has opened, also when asked after that', async () => {
      const { recovery } = await startAt('/settings');

      expect(await isSettled(recovery)).toBe(true);
    });

    it('waits while the page is about to reload, and for a first screen still on its way', async () => {
      const { recovery } = await startAt('/overview');
      expect(await isSettled(recovery)).toBe(false);

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [provideRouter([{ path: 'settings', component: Screen }])],
      });
      const early = TestBed.inject(RouteChunkRecovery);
      expect(await isSettled(early)).toBe(false);
      await TestBed.inject(Router).navigateByUrl('/settings');
      expect(await isSettled(early)).toBe(true);
    });

    it('waits no longer than its limit for a screen that does not come', async () => {
      vi.useFakeTimers();
      try {
        TestBed.configureTestingModule({ providers: [provideRouter([])] });
        const recovery = TestBed.inject(RouteChunkRecovery);
        void recovery.firstScreenSettled();

        vi.advanceTimersByTime(FIRST_SCREEN_WAIT_MS - 1);
        expect(recovery.isFirstScreenSettled()).toBe(false);
        vi.advanceTimersByTime(1);
        expect(recovery.isFirstScreenSettled()).toBe(true);
        expect(await isSettled(recovery)).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it('goes on behind the error state, and when the screen’s own code threw', async () => {
      storage.write(CHUNK_RELOAD_MARK_KEY, SPENT);
      expect(await isSettled((await startAt('/overview')).recovery)).toBe(true);

      overview = () => Promise.reject(new TypeError('boom'));
      expect(await isSettled((await startAt('/overview')).recovery)).toBe(true);
    });
  });

  describe('the address bar (#1525)', () => {
    const failedUrl = '/p/a/questions?x=1#2';

    /** One app start at `startUrl`, the page's address, as after a full page load of it. */
    async function openAt(startUrl: string): Promise<{
      router: Router;
      recovery: RouteChunkRecovery;
      browser: RecordingPlatformLocation;
    }> {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideRouter([
            { path: 'p/:slug/questions', loadComponent: () => overview() },
            { path: 'settings', component: Screen },
          ]),
          {
            provide: PlatformLocation,
            useFactory: () => new RecordingPlatformLocation({ startUrl: `https://tc.test${startUrl}` }),
          },
          { provide: CHUNK_RECOVERY_PLATFORM, useValue: { storage, load } },
          { provide: ErrorHandler, useValue: { handleError: () => undefined } },
        ],
      });
      const recovery = TestBed.inject(RouteChunkRecovery);
      recovery.start();
      const router = TestBed.inject(Router);
      // What `initialNavigation()` does, with its failure caught: the address bar's URL, replacing its entry.
      await router.navigateByUrl(startUrl, { replaceUrl: true }).catch(() => false);
      return { router, recovery, browser: TestBed.inject(PlatformLocation) as RecordingPlatformLocation };
    }

    it('keeps the failed first screen’s path, query and fragment while the error state shows', async () => {
      storage.write(CHUNK_RELOAD_MARK_KEY, SPENT);

      const { recovery, browser } = await openAt(failedUrl);

      expect(recovery.failed()).toBe(true);
      expect(browser.url).toBe(failedUrl);
      expect(browser.pushedEntries, 'restored in place, no new history entry').toBe(0);
    });

    it('keeps the failed first screen’s URL for its automatic reload, so the page reloads in place', async () => {
      const { recovery, browser } = await openAt(failedUrl);

      expect(recovery.failed()).toBe(false);
      expect(load).toHaveBeenCalledExactlyOnceWith(failedUrl);
      expect(browser.url).toBe(failedUrl);
      expect(browser.pushedEntries).toBe(0);
    });

    it('loads an in-app target afresh from the screen it left, so Back returns there', async () => {
      const { router, browser } = await openAt('/settings');

      await router.navigateByUrl(failedUrl).catch(() => false);

      expect(load).toHaveBeenCalledExactlyOnceWith(failedUrl);
      expect(browser.url).toBe('/settings');
      expect(browser.pushedEntries).toBe(0);
    });

    it('shows a failed in-app target in place when the error state shows at once', async () => {
      const { router, recovery, browser } = await openAt('/settings');
      storage.isWritable = false;

      await router.navigateByUrl(failedUrl).catch(() => false);

      expect(recovery.failed()).toBe(true);
      expect(browser.url).toBe(failedUrl);
      expect(browser.pushedEntries, 'no extra history entry').toBe(0);
    });
  });

  describe('a control whose chunk failed (#1519)', () => {
    const controlChunkFailure = (): TypeError =>
      new TypeError('Failed to fetch dynamically imported module: https://tc.test/chunk-menu-Ab12Cd34.js');

    it('loads the current screen afresh, since Chromium never retries that import in place', async () => {
      const { recovery } = await startAt('/settings');

      recovery.lazyChunkFailed(controlChunkFailure());

      expect(load).toHaveBeenCalledExactlyOnceWith('/settings');
      expect(storage.read(CHUNK_RELOAD_MARK_KEY)).toBe('1');
      expect(recovery.failed()).toBe(false);
    });

    it('reloads the address the page shows when the press comes before the first screen has opened', () => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideRouter([{ path: 'settings', component: Screen }]),
          { provide: CHUNK_RECOVERY_PLATFORM, useValue: { storage, load } },
          { provide: LocationStrategy, useClass: MockLocationStrategy },
        ],
      });
      (TestBed.inject(LocationStrategy) as MockLocationStrategy).internalPath = '/p/a/board?x=1';
      const recovery = TestBed.inject(RouteChunkRecovery);

      recovery.lazyChunkFailed(controlChunkFailure());

      expect(TestBed.inject(Router).url).toBe('/');
      expect(load).toHaveBeenCalledExactlyOnceWith('/p/a/board?x=1');
    });

    it('loads afresh again after the reloaded screen opened, since every reload follows a press', async () => {
      const first = await startAt('/settings');
      first.recovery.lazyChunkFailed(controlChunkFailure());
      load.mockClear();

      const { recovery } = await startAt('/settings');
      recovery.lazyChunkFailed(controlChunkFailure());

      expect(load).toHaveBeenCalledExactlyOnceWith('/settings');
      expect(recovery.failed()).toBe(false);
    });

    it('shows the error state where the tab cannot keep the mark', async () => {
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
      expect(storage.read(CHUNK_RELOAD_MARK_KEY)).toBeNull();
    });
  });
});

describe('CHUNK_RECOVERY_PLATFORM.load (#1519)', () => {
  function platformAt(href: string) {
    const location = { href, assign: vi.fn<(url: string) => void>(), reload: vi.fn<() => void>() };
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: DOCUMENT, useValue: { defaultView: null, baseURI: 'https://tc.test/', location } },
      ],
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    return { platform: TestBed.inject(CHUNK_RECOVERY_PLATFORM), location };
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['a fragment', 'https://tc.test/p/team-console/questions#1', '/p/team-console/questions#1'],
    ['a query and a fragment', 'https://tc.test/p/a/board?x=1#y', '/p/a/board?x=1#y'],
    ['none', 'https://tc.test/p/a/board', '/p/a/board'],
  ])('reloads the page when the target is the address it shows, with %s', (_case, href, url) => {
    const { platform, location } = platformAt(href);

    platform.load(url);

    // `assign` of the same address with a fragment would only scroll to it: no load, the chunks never fetched again.
    expect(location.reload).toHaveBeenCalledOnce();
    expect(location.assign).not.toHaveBeenCalled();
  });

  it('loads another address with `assign`, its query and fragment kept', () => {
    const { platform, location } = platformAt('https://tc.test/');

    platform.load('/p/team-console/questions#1');

    expect(location.assign).toHaveBeenCalledExactlyOnceWith('/p/team-console/questions#1');
    expect(location.reload).not.toHaveBeenCalled();
  });
});
