import { DOCUMENT, LocationStrategy } from '@angular/common';
import {
  DestroyRef,
  EnvironmentProviders,
  Injectable,
  InjectionToken,
  computed,
  inject,
  provideAppInitializer,
  signal,
} from '@angular/core';
import { NavigationEnd, NavigationError, Router } from '@angular/router';
import { deviceStorageOf, type DeviceStorage } from './device-storage';

/**
 * `sessionStorage` key holding the URL of the one automatic reload a failed screen chunk gets (#1316). Per tab, so a
 * reload in one window never spends another's, and cleared by the next screen that opens.
 */
export const CHUNK_RELOAD_MARK_KEY = 'tc.chunk-reload.v1';

/**
 * `sessionStorage` key holding when a control's lazy chunk (a menu, a sheet) last got its automatic reload (#1519). Not
 * cleared by a screen opening, as the screen mark is: the reload lands on the same screen, so only time can tell a
 * second failure on the fresh page from the first one.
 */
export const LAZY_CHUNK_RELOAD_MARK_KEY = 'tc.lazy-chunk-reload.v1';

/** A control's chunk that fails again within this long of its reload gets the error state, never another reload. */
export const LAZY_CHUNK_RELOAD_WINDOW_MS = 10 * 60 * 1000;

/**
 * Each engine words a failed `import()` differently: Chromium, WebKit, Firefox, and webpack-style loaders.
 */
const CHUNK_LOAD_FAILURE =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk [\w-]+ failed/i;

/** Whether `error` is a lazy chunk that did not load, as opposed to a screen whose own code threw. */
export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return error.name === 'ChunkLoadError' || CHUNK_LOAD_FAILURE.test(error.message);
}

/** The browser surface the recovery touches, behind a token so specs never reload the test runner. */
export interface ChunkRecoveryPlatform {
  readonly storage: DeviceStorage;
  /** A full page load of `url`: the screen's chunks are fetched afresh. */
  load(url: string): void;
}

export const CHUNK_RECOVERY_PLATFORM = new InjectionToken<ChunkRecoveryPlatform>('CHUNK_RECOVERY_PLATFORM', {
  providedIn: 'root',
  factory: () => {
    const document = inject(DOCUMENT);
    return {
      storage: deviceStorageOf(document.defaultView, 'chunk recovery', 'session'),
      load: (url) => document.location.assign(url),
    };
  },
});

/**
 * A screen whose lazy chunk did not load (#1316) — typically right after a PWA switched to a new build, when a chunk
 * fetch is cut off — would leave `<main>` blank with nothing to retry: the router only reports a `NavigationError`.
 *
 * - The first such failure loads the screen's URL once more as a full page, which fetches its chunks afresh.
 * - If that load fails the same way, `failed()` turns on so the shell shows an error state with a manual reload;
 *   it never reloads by itself again, so a deploy that is still broken cannot loop.
 * - Any screen that opens clears both, so a later failure gets its own automatic reload.
 * - Without `sessionStorage` there is no loop guard, so the error state shows at once.
 */
@Injectable({ providedIn: 'root' })
export class RouteChunkRecovery {
  private readonly router = inject(Router);
  private readonly platform = inject(CHUNK_RECOVERY_PLATFORM);
  private readonly locationStrategy = inject(LocationStrategy);
  private readonly destroyRef = inject(DestroyRef);

  private readonly failedUrl = signal<string | null>(null);
  private isStarted = false;

  /** A screen's code did not load even after the automatic reload. */
  readonly failed = computed(() => this.failedUrl() !== null);

  /** Listens from before the first navigation, so a failure of the very first screen is caught too. */
  start(): void {
    if (this.isStarted) {
      return;
    }
    this.isStarted = true;
    const events = this.router.events.subscribe((event) => {
      if (event instanceof NavigationEnd) {
        this.onScreenOpened();
      } else if (event instanceof NavigationError && isChunkLoadError(event.error)) {
        this.onChunkFailed(event.url);
      }
    });
    this.destroyRef.onDestroy(() => events.unsubscribe());
  }

  /** The error state's reload: one more full load of the screen that failed, keeping the mark so it cannot loop. */
  reload(): void {
    this.platform.load(this.externalUrlOf(this.failedUrl() ?? this.router.url));
  }

  /**
   * A chunk a control loads on a press (a menu, a sheet) did not load (#1519). Chromium keeps that failed `import()`
   * for the page's life, so the control can never open again in place: the first failure loads the current screen
   * afresh, one that follows within `LAZY_CHUNK_RELOAD_WINDOW_MS` shows the error state and its manual reload. Any
   * other error is left to the caller's `ErrorHandler` report.
   */
  lazyChunkFailed(error: unknown): void {
    if (!isChunkLoadError(error)) {
      return;
    }
    const url = this.router.url;
    const storage = this.platform.storage;
    const now = Date.now();
    const reloadedAt = Number(storage.read(LAZY_CHUNK_RELOAD_MARK_KEY));
    const isFreshFailure = !(now - reloadedAt < LAZY_CHUNK_RELOAD_WINDOW_MS);
    if (isFreshFailure && storage.write(LAZY_CHUNK_RELOAD_MARK_KEY, String(now))) {
      console.warn('[chunks] a control did not load; loading the screen once more', url);
      this.platform.load(this.externalUrlOf(url));
      return;
    }
    console.error('[chunks] a control did not load after a reload; showing the error state', url);
    this.failedUrl.set(url);
  }

  private onChunkFailed(url: string): void {
    const storage = this.platform.storage;
    if (storage.read(CHUNK_RELOAD_MARK_KEY) === null && storage.write(CHUNK_RELOAD_MARK_KEY, url)) {
      console.warn('[chunks] a screen did not load; loading it once more', url);
      this.platform.load(this.externalUrlOf(url));
      return;
    }
    console.error('[chunks] a screen did not load after a reload; showing the error state', url);
    this.failedUrl.set(url);
  }

  private onScreenOpened(): void {
    this.failedUrl.set(null);
    const storage = this.platform.storage;
    if (storage.read(CHUNK_RELOAD_MARK_KEY) !== null) {
      storage.remove(CHUNK_RELOAD_MARK_KEY);
    }
  }

  private externalUrlOf(url: string): string {
    return this.locationStrategy.prepareExternalUrl(url);
  }
}

/** Starts `RouteChunkRecovery` with the app, ahead of the router's first navigation. */
export function provideRouteChunkRecovery(): EnvironmentProviders {
  return provideAppInitializer(() => inject(RouteChunkRecovery).start());
}
