import { DOCUMENT, Location, LocationStrategy } from '@angular/common';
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
 * `sessionStorage` key counting the automatic reloads a failed screen chunk has had (#1316). Per tab, so a reload in
 * one window never spends another's, and cleared by the next screen that opens.
 */
export const CHUNK_RELOAD_MARK_KEY = 'tc.chunk-reload.v1';

/** Two: the reload itself can lose a file, as Chromium did in every trace of #1316, so it gets one more try. */
export const CHUNK_RELOADS_MAX = 2;

/** A first screen that waits for an answer longer than this holds the background back no more. */
export const FIRST_SCREEN_WAIT_MS = 10_000;

/** An unreadable mark is one an older build left (it held the URL): that build had made its one reload. */
function reloadsOf(mark: string | null): number {
  if (mark === null) {
    return 0;
  }
  const count = Number(mark);
  return Number.isInteger(count) && count > 0 ? count : 1;
}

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
  /** A full page load of `url`, its query and fragment kept: the screen's chunks are fetched afresh. */
  load(url: string): void;
}

export const CHUNK_RECOVERY_PLATFORM = new InjectionToken<ChunkRecoveryPlatform>('CHUNK_RECOVERY_PLATFORM', {
  providedIn: 'root',
  factory: () => {
    const document = inject(DOCUMENT);
    return {
      storage: deviceStorageOf(document.defaultView, 'chunk recovery', 'session'),
      // `assign` of the current address with a fragment only scrolls to it (#1519): reload that one instead.
      load: (url) =>
        new URL(url, document.baseURI).href === document.location.href
          ? document.location.reload()
          : document.location.assign(url),
    };
  },
});

/**
 * A screen whose lazy chunk did not load (#1316) — typically right after a PWA switched to a new build, when a chunk
 * fetch is cut off — would leave `<main>` blank with nothing to retry: the router only reports a `NavigationError`.
 *
 * - Such a failure loads the screen's URL once more as a full page, which fetches its chunks afresh; if that page fails
 *   the same way, it is loaded one last time (`CHUNK_RELOADS_MAX`).
 * - After that `failed()` turns on, so the shell shows an error state with a manual reload; it never reloads by itself
 *   again, so a deploy that is still broken cannot loop.
 * - Any screen that opens clears both, so a later failure gets its own automatic reloads.
 * - Without `sessionStorage` there is no loop guard, so the error state shows at once.
 * - The address bar keeps the failed URL (#1525): the router puts back its last good URL on a failed navigation —
 *   `/` when no screen has opened yet — so a manual refresh would leave the screen the owner asked for.
 */
@Injectable({ providedIn: 'root' })
export class RouteChunkRecovery {
  private readonly router = inject(Router);
  private readonly platform = inject(CHUNK_RECOVERY_PLATFORM);
  private readonly locationStrategy = inject(LocationStrategy);
  private readonly location = inject(Location);
  private readonly destroyRef = inject(DestroyRef);

  private readonly failedUrl = signal<string | null>(null);
  private isStarted = false;
  private hasOpenedScreen = false;
  private readonly hasSettled = signal(false);
  private resolveSettled: () => void = () => undefined;
  private readonly settled = new Promise<void>((resolve) => (this.resolveSettled = resolve));

  /** `firstScreenSettled` for a template's `@defer (when …)`. */
  readonly isFirstScreenSettled = this.hasSettled.asReadonly();

  /** A screen's code did not load even after the automatic reloads. */
  readonly failed = computed(() => this.failedUrl() !== null);

  /** Listens from before the first navigation, so a failure of the very first screen is caught too. */
  start(): void {
    if (this.isStarted) {
      return;
    }
    this.isStarted = true;
    if (this.router.navigated) {
      this.settle();
    }
    const events = this.router.events.subscribe((event) => {
      if (event instanceof NavigationEnd) {
        this.onScreenOpened();
      } else if (event instanceof NavigationError && isChunkLoadError(event.error)) {
        this.onChunkFailed(event.url);
      } else if (event instanceof NavigationError) {
        this.settle();
      }
    });
    const longestWait = setTimeout(() => this.settle(), FIRST_SCREEN_WAIT_MS);
    this.destroyRef.onDestroy(() => {
      events.unsubscribe();
      clearTimeout(longestWait);
    });
  }

  /**
   * Resolves once the first screen has opened, has failed for good, or has kept everyone waiting for
   * `FIRST_SCREEN_WAIT_MS`; never while a reload is on its way. What loads in the background waits for it (#1316): a file dropped for a background part stays failed for the page's life, and
   * would take down a screen that shares it.
   */
  firstScreenSettled(): Promise<void> {
    this.start();
    return this.settled;
  }

  /** The error state's reload: one more full load of the screen that failed, keeping the mark so it cannot loop. */
  reload(): void {
    this.platform.load(this.externalUrlOf(this.failedUrl() ?? this.router.url));
  }

  /**
   * A chunk a control loads on a press (a menu, a sheet) did not load (#1519). Chromium keeps that failed `import()`
   * for the page's life, so the control can never open again in place: the screen loads afresh, the way a screen
   * whose own chunk failed does. Each such reload follows a press, so it cannot loop; the screen that opens clears the
   * mark, so the next failure reloads again. Any other error is left to the caller's `ErrorHandler` report.
   */
  lazyChunkFailed(error: unknown): void {
    if (isChunkLoadError(error)) {
      // The address the page shows: a press can come while the first screen still loads, before `router.url` has it.
      this.onChunkFailed(this.locationStrategy.path(true));
    }
  }

  private settle(): void {
    this.hasSettled.set(true);
    this.resolveSettled();
  }

  private onChunkFailed(url: string): void {
    const storage = this.platform.storage;
    const reloads = reloadsOf(storage.read(CHUNK_RELOAD_MARK_KEY));
    if (reloads < CHUNK_RELOADS_MAX && storage.write(CHUNK_RELOAD_MARK_KEY, String(reloads + 1))) {
      console.warn('[chunks] a screen did not load; loading it once more', url);
      // Before any screen, the URL is the one this page was opened at: the reload replaces this history entry rather
      // than adding one after the router's `/`. An in-app failure keeps the screen it left, so Back returns to it.
      if (!this.hasOpenedScreen) {
        this.showAddress(url);
      }
      this.platform.load(this.externalUrlOf(url));
      return;
    }
    console.error('[chunks] a screen did not load after its reloads; showing the error state', url);
    this.showAddress(url);
    this.failedUrl.set(url);
    this.settle();
  }

  /**
   * Puts `url` back in the address bar in place, never as a new history entry, keeping the router's history state.
   * Keeping `this.location.getState()` here relies on the router's default `canceledNavigationResolution: 'replace'`
   * (#1529); recheck this if the app ever switches to `'computed'`.
   */
  private showAddress(url: string): void {
    if (this.location.path(true) !== url) {
      this.location.replaceState(url, '', this.location.getState());
    }
  }

  private onScreenOpened(): void {
    this.hasOpenedScreen = true;
    this.failedUrl.set(null);
    this.settle();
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
