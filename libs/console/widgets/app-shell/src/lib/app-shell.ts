import { DOCUMENT, Location, NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  ErrorHandler,
  inject,
  Injector,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import type { AccountStopEntry, AccountStopsStore, StopWords } from '@console/entities/account-stop';
import type { NoticesStore } from '@console/entities/notice';
import { ADD_PROJECT_URL, NeedsYouCounts, ProjectsStore, spaceLocationOf } from '@console/entities/project';
import { RUNNER_HELP_KEYS, RunnerHelpEntry } from '@console/entities/runner';
import {
  LocalNumberPipe,
  localNumberOf,
  TranslocoPipe,
  TranslocoPluralPipe,
  TranslocoService,
} from '@console/shared/i18n';
import { PersistedStateStore, scrollKeyOf } from '@console/shared/persisted-state';
import { AppBadge, RouteChunkRecovery } from '@console/shared/platform';
import { EnvironmentMark } from '@console/entities/app-info';
import {
  ActionBar,
  ActionBarItem,
  Button,
  Chip,
  CountBadge,
  Icon,
  IconButton,
  isPageScrollLocked,
  isTabletSignal,
  LAZY_CHUNK_FAILURE,
  List,
  ListRow,
  StateBlock,
  TopBar,
  TopBarActions,
} from '@console/shared/ui';
import { filter, map } from 'rxjs';
import { ProjectSwitcher, ToastOutlet } from './deferred-ui';
import { restoreScroll, type ScrollRestore } from './scroll-restore';
import { areaTitleKeyOf, shellAreaOf } from './shell-location';
import { StoppedBanner } from './stopped-banner';

interface LoadedNotices {
  readonly store: NoticesStore;
  readonly badgeTextOf: (count: number, format: (n: number) => string) => string;
}

/**
 * Screens that decide themselves where they open, so no place is kept for them: the chat opens at its end or at the
 * first line of a long reply (#1643), and a place put back after that would hide the newest message (#1555).
 */
const SELF_PLACED_SCREENS: ReadonlySet<string> = new Set(['chat']);

/** The shell's row of «Остановить всё» (#1559): the control, or since when the work is stopped. */
export interface ShellStop {
  readonly entry: Exclude<AccountStopEntry, null>;
  /** «сегодня в 14:05»; empty while nothing is stopped. */
  readonly when: string;
}

/** A finger leaves the row just before its tap becomes a click: the rows hold still until that click has landed. */
export const ROW_LEAVE_MS = 300;

/**
 * The frame around every screen: the Paper Desk sidebar on wide screens (pinned beside the page), a sticky top bar
 * that opens the projects sheet on the phone, and `<main>`. Only the document scrolls (#274): no scroll inside a
 * scroll, and on the iPhone a tap on the status bar takes the page to the top. The shell owns scroll persistence:
 * it records the document's position per project screen and restores it after each navigation.
 */

@Component({
  selector: 'tc-app-shell',
  imports: [
    ActionBar,
    ActionBarItem,
    Button,
    Chip,
    CountBadge,
    EnvironmentMark,
    Icon,
    IconButton,
    List,
    ListRow,
    LocalNumberPipe,
    NgTemplateOutlet,
    ProjectSwitcher,
    RouterLink,
    RouterOutlet,
    StateBlock,
    StoppedBanner,
    ToastOutlet,
    TopBar,
    TranslocoPipe,
    TranslocoPluralPipe,
  ],
  // A kit control whose lazy chunk fails (the bars' «Ещё», #1519) gets the shell's chunk recovery.
  providers: [{ provide: LAZY_CHUNK_FAILURE, useExisting: RouteChunkRecovery }],
  templateUrl: './app-shell.html',
  styleUrl: './app-shell.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-app-shell',
    '[class.tc-app-shell--sidebar]': 'hasSidebar()',
    '(window:scroll)': 'onScroll()',
  },
})
export class AppShell {
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly injector = inject(Injector);
  private readonly transloco = inject(TranslocoService);
  private readonly state = inject(PersistedStateStore);
  private readonly badge = inject(AppBadge);
  private readonly errorHandler = inject(ErrorHandler);

  protected readonly projects = inject(ProjectsStore);
  /** A screen whose code did not load even after one automatic reload (#1316). */
  protected readonly chunks = inject(RouteChunkRecovery);
  protected readonly needsYou = inject(NeedsYouCounts);
  /** The notice inbox, once its chunk has loaded (#123: it stays out of the initial bundle, like the projects sheet). */
  private readonly notices = signal<LoadedNotices | null>(null);
  /**
   * Notices are an account owner's (#793 slice 5): the entry appears once a read succeeded, so a member (403) — or
   * anyone whose first read failed — never sees it. A later failed refresh keeps the store `ready`: the entry stays and
   * the badge hides rather than show a stale count (UX note "Error").
   */
  protected readonly showsNotices = computed(() => this.notices()?.store.status() === 'ready');
  /** «Лимиты» are the account owner's too (#1326): the same owner signal, at no extra request. */
  protected readonly showsLimits = this.showsNotices;
  /**
   * Whether the owner's rows may still come. After a failed read only on a known owner's device: elsewhere the places
   * would stay empty for as long as the server fails.
   */
  private readonly expectsOwnerRows = computed(() => {
    const ownsAccount = this.state.ownsAccount();
    return ownsAccount ?? (this.notices()?.store.failure() ?? null) === null;
  });
  /**
   * #1689: the place of the owner's rows is kept until their read has answered, so their arrival moves no link out
   * from under a press. Someone who turns out to own no account loses the empty places at once, or when the pointer
   * leaves the sidebar's rows if it is on one, and has none from the start on the next visit.
   */
  protected readonly keepsOwnerPlaces = signal(this.expectsOwnerRows());
  /** The same for the stop row (#1559), where this device saw it last: while it is not offered, nothing is kept. */
  protected readonly keepsStopPlace = signal(this.state.showsStop());
  private readonly isPointerOnRow = signal(false);
  private rowLeaveTimer: ReturnType<typeof setTimeout> | null = null;
  protected readonly noticeCount = computed(() => this.notices()?.store.badgeCount() ?? 0);
  protected readonly noticeBadgeText = computed(() => {
    const loaded = this.notices();
    const format = (n: number): string => localNumberOf(n, this.transloco.getActiveLang());
    return loaded === null ? format(0) : loaded.badgeTextOf(this.noticeCount(), format);
  });
  /** The menu sheet's «Уведомления» row, shown exactly when the sidebar's is (#1518). */
  private readonly sheetNotices = computed(() =>
    this.showsNotices() ? { count: this.noticeCount(), text: this.noticeBadgeText() } : null,
  );
  /** Which owned accounts are stopped (#1559), once its chunk has loaded, like the notices. */
  private readonly stops = signal<{ readonly store: AccountStopsStore; readonly words: StopWords } | null>(
    null,
  );
  /** `null` for a member, while the console does not offer the control, and until the first read answered. */
  protected readonly stop = computed((): ShellStop | null => {
    const stops = this.stops();
    const entry = stops?.store.entry() ?? null;
    if (stops === null || entry === null) {
      return null;
    }
    const at = stops.store.stoppedAt();
    return { entry, when: at === null ? '' : stops.words.when(at) };
  });
  /**
   * `stop` as the sidebar shows it: on a device that has no place kept for the row, it comes in only while the pointer
   * is on no row, so it lifts none from under a press (#1689).
   */
  protected readonly stopRow = signal<ShellStop | null>(null);
  /** #1559: what the banner reads while an account the reader sees is stopped; its chunk loads only then. */
  protected readonly stoppedWork = computed(() => {
    const stops = this.stops();
    return stops?.store.hasStopped() === true ? stops : null;
  });
  private readonly runnerHelp = inject(RunnerHelpEntry);
  /** #1552: the runner help's entry label (an i18n key) while a runner problem lasts; `null` hides the entry. */
  protected readonly runnerHelpLabel = computed(() => {
    const problem = this.runnerHelp.problem();
    return problem === null ? null : `runners.help.entry.${RUNNER_HELP_KEYS[problem]}`;
  });
  /** The phone's bar shows its other actions once it is known whether the bell is among them (#1733). */
  protected readonly haveNoticesAnswered = computed(() => {
    const status = this.notices()?.store.status() ?? 'idle';
    return status !== 'idle' && status !== 'loading';
  });
  /** The current screen's own action in the phone's top bar (#114: Commands in a project space). */
  protected readonly screenAction = inject(TopBarActions).template;

  private readonly document = inject(DOCUMENT);
  private readonly main = viewChild.required<ElementRef<HTMLElement>>('main');
  private scrollFrame: number | null = null;
  private scrollRestore: ScrollRestore | null = null;
  private openingProjects = false;
  private openingStop = false;

  /** `null` until the first navigation has ended: a project's waits for the projects. */
  private readonly arrivedUrl = toSignal<string | null, string | null>(
    this.router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      map((event) => event.urlAfterRedirects),
    ),
    { initialValue: this.router.navigated ? this.router.url : null },
  );
  private readonly url = computed(() => this.arrivedUrl() ?? this.router.url);
  /** What the phone's bar belongs to: the screen, whatever its filters and tabs put into the address. */
  protected readonly barRow = computed(() => this.arrivedUrl()?.split(/[?#]/, 1)[0] ?? null);
  /** A project's own actions never all fit beside its name on a phone; known from the address, before it has loaded. */
  protected readonly isBarFull = computed(
    () => spaceLocationOf(this.arrivedUrl() ?? this.location.path()) !== null,
  );

  private readonly isTablet = isTabletSignal();
  protected readonly hasSidebar = computed(() => !this.isTablet());

  protected readonly area = computed(() => shellAreaOf(this.url()));
  /** The sidebar's Add project: All projects at its GitHub section (#194). */
  protected readonly addProjectUrl = ADD_PROJECT_URL;
  protected readonly space = computed(() => spaceLocationOf(this.url()));
  protected readonly currentProject = computed(() => {
    const slug = this.space()?.slug;
    return slug === undefined ? undefined : this.projects.bySlug(slug);
  });

  /** What the phone top bar says: the project, the cross-project screen, or the app. */
  protected readonly titleKey = computed(() => areaTitleKeyOf(this.area()) ?? 'app.name');

  /** The shell's own lazy parts share files with the screens, so they load after the first one (#1316). */
  protected readonly isFirstScreenSettled = this.chunks.isFirstScreenSettled;

  constructor() {
    const destroyRef = inject(DestroyRef);
    // Cross-project routes have no guard that awaits the list; the sidebar needs it either way.
    void this.projects.ready();
    destroyRef.onDestroy(this.needsYou.start());
    this.loadLazily(destroyRef, async () => {
      const { NoticesStore: Store, noticeBadgeTextOf } = await import('@console/entities/notice');
      return () => {
        const store = this.injector.get(Store);
        this.notices.set({ store, badgeTextOf: noticeBadgeTextOf });
        return store.start();
      };
    });
    this.loadLazily(destroyRef, async () => {
      const { AccountStopsStore: Store, StopWords: Words } = await import('@console/entities/account-stop');
      return () => {
        const store = this.injector.get(Store);
        this.stops.set({ store, words: this.injector.get(Words) });
        return store.start();
      };
    });
    effect(() => {
      const status = this.notices()?.store.status();
      if (status === 'ready' || status === 'forbidden') {
        this.state.setOwnsAccount(status === 'ready');
      }
    });
    effect(() => {
      const store = this.stops()?.store;
      if (store?.status() === 'ready') {
        this.state.setShowsStop(store.entry() !== null);
      }
    });
    effect(() => {
      const stop = this.stop();
      const wouldMoveRows = stop !== null && !this.keepsStopPlace() && untracked(this.stopRow) === null;
      if (!wouldMoveRows || !this.isPointerOnRow()) {
        this.stopRow.set(stop);
      }
    });
    // Only ever closes a place: one that opened by itself would move the rows it is there to hold.
    effect(() => {
      const closesOwner = !this.expectsOwnerRows();
      const closesStop = !this.state.showsStop();
      if (this.isPointerOnRow()) {
        return;
      }
      if (closesOwner) {
        this.keepsOwnerPlaces.set(false);
      }
      if (closesStop) {
        this.keepsStopPlace.set(false);
      }
    });
    // A sidebar that goes away under the pointer sends no leave.
    effect(() => {
      if (!this.hasSidebar()) {
        this.clearRowLeave();
        this.isPointerOnRow.set(false);
      }
    });
    destroyRef.onDestroy(() => this.clearRowLeave());
    // The app icon's number is Needs you (#36): set after each refresh (on open, on return to the front, each
    // minute while visible) and cleared at 0. A push itself cannot change it in v1 (ADR 0001, "Not yet").
    effect(() => {
      if (this.needsYou.refreshedAt() === null) {
        return;
      }
      const total = this.needsYou.total();
      void this.badge.set(total);
    });

    const navigations = this.router.events
      .pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd))
      .subscribe((event) => this.onNavigated(event.urlAfterRedirects));
    destroyRef.onDestroy(() => {
      navigations.unsubscribe();
      this.scrollRestore?.cancel();
    });
    // The shell may be created after the first navigation already ended (tests, a late mount).
    if (this.router.navigated) {
      this.onNavigated(this.router.url);
    }
  }

  /**
   * Loads a part of the shell after the shell is up, so it never blocks the shell's render (notices UX note
   * "Loading"): `load` brings the chunk, the function it answers starts the part and returns its stop. A chunk that
   * cannot load (offline, a stale service-worker cache) is reported and tried again on the next navigation.
   */
  private loadLazily(destroyRef: DestroyRef, load: () => Promise<() => () => void>): void {
    let isDestroyed = false;
    let isDone = false;
    let isLoading = false;
    const attempt = async (): Promise<void> => {
      if (isLoading || isDestroyed || isDone) {
        return;
      }
      isLoading = true;
      try {
        // A background file the browser drops would otherwise take the first screen down with it (#1316).
        await this.chunks.firstScreenSettled();
        const start = await load();
        if (isDestroyed) {
          return;
        }
        isDone = true;
        destroyRef.onDestroy(start());
      } catch (error: unknown) {
        this.errorHandler.handleError(error);
      } finally {
        isLoading = false;
      }
    };
    const retries = this.router.events
      .pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd))
      .subscribe(() => void attempt());
    destroyRef.onDestroy(() => {
      isDestroyed = true;
      retries.unsubscribe();
    });
    void attempt();
  }

  /**
   * The sheet, and the CDK dialog under it, load on the first tap rather than with the app (#123: the initial bundle);
   * the service worker has the chunk on the device already. A second tap while it loads opens nothing more. A chunk
   * that cannot load (offline, a stale service-worker cache) is reported and handed to the chunk recovery, since
   * Chromium refuses every later import of it (#1519); the switch stays pressable (#1423 S9b).
   */
  protected async openProjects(): Promise<void> {
    if (this.openingProjects) {
      return;
    }
    this.openingProjects = true;
    try {
      const { openProjectsSheet } = await import('./projects-sheet');
      openProjectsSheet(this.injector, {
        showsLimits: this.showsLimits,
        keepsOwnerPlaces: this.keepsOwnerPlaces(),
        keepsStopPlace: this.keepsStopPlace(),
        notices: this.sheetNotices,
        area: this.area,
        stop: this.stop,
        openStop: () => void this.openStop(),
      });
    } catch (error: unknown) {
      this.errorHandler.handleError(error);
      this.chunks.lazyChunkFailed(error);
    } finally {
      this.openingProjects = false;
    }
  }

  /** «Остановить всё» was pressed (#1559): its confirmation loads on the first press, as the projects sheet does. */
  protected async openStop(): Promise<void> {
    if (this.openingStop) {
      return;
    }
    this.openingStop = true;
    try {
      const { StopEverything } = await import('@console/features/stop-account');
      await this.injector.get(StopEverything).open();
    } catch (error: unknown) {
      this.errorHandler.handleError(error);
      this.chunks.lazyChunkFailed(error);
    } finally {
      this.openingStop = false;
    }
  }

  /** The entry was pressed: the help opens the current problem's dialog, and focus comes back to the entry. */
  protected openRunnerHelp(event: Event): void {
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>('button') : null;
    this.runnerHelp.open(target);
  }

  /** Rows are buttons (a RouterLink on the row host would add a second tab stop); the phone's Settings icon stays a link. */
  protected async go(url: string): Promise<void> {
    await this.router.navigateByUrl(url);
  }

  protected retry(): void {
    void this.projects.load();
  }

  protected reload(): void {
    this.document.location.reload();
  }

  protected onScroll(): void {
    // One store write per frame at most; the store debounces the storage write on top of that.
    if (this.scrollFrame !== null) {
      return;
    }
    this.scrollFrame = requestAnimationFrame(() => {
      this.scrollFrame = null;
      const location = this.space();
      // While a restore waits for the content, scroll events are the browser clamping, not a new position; while a
      // sheet is open they are the lock pinning the page.
      if (
        location !== null &&
        !SELF_PLACED_SCREENS.has(scrollKeyOf(location.path)) &&
        this.scrollRestore?.isPending() !== true &&
        !isPageScrollLocked(this.document)
      ) {
        this.state.setScroll(location.slug, scrollKeyOf(location.path), this.scroller().scrollTop);
      }
    });
  }

  /**
   * A press always begins with the pointer on a row, a finger's too. One that rests beside the rows has nothing to
   * press, so it must not keep the empty places open.
   */
  protected onSidebarPointed(event: Event): void {
    if (event.target instanceof Element && event.target.closest('a, button') !== null) {
      this.clearRowLeave();
      this.isPointerOnRow.set(true);
    } else {
      this.onRowLeft();
    }
  }

  protected onRowLeft(): void {
    if (this.isPointerOnRow() && this.rowLeaveTimer === null) {
      this.rowLeaveTimer = setTimeout(() => {
        this.rowLeaveTimer = null;
        this.isPointerOnRow.set(false);
      }, ROW_LEAVE_MS);
    }
  }

  private clearRowLeave(): void {
    if (this.rowLeaveTimer !== null) {
      clearTimeout(this.rowLeaveTimer);
      this.rowLeaveTimer = null;
    }
  }

  private onNavigated(url: string): void {
    this.keepsOwnerPlaces.set(this.expectsOwnerRows());
    this.keepsStopPlace.set(this.state.showsStop());
    const location = spaceLocationOf(url);
    let top = 0;
    if (location !== null && this.projects.isActive(location.slug)) {
      this.state.setActiveSlug(location.slug);
      this.state.setLastPath(location.slug, location.path);
      const screen = scrollKeyOf(location.path);
      top = SELF_PLACED_SCREENS.has(screen) ? 0 : this.state.scrollOf(location.slug, screen);
    }
    this.scrollRestore?.cancel();
    // A screen opened with a fragment (a tapped notification's `#n`, #36) brings its own target into view;
    // restoring the saved position would scroll it away again.
    if (url.includes('#')) {
      this.scrollRestore = null;
      return;
    }
    // The new screen is in the DOM only after the next render; the router's own restoration is off.
    afterNextRender(
      () => (this.scrollRestore = restoreScroll(this.scroller(), this.main().nativeElement, top)),
      { injector: this.injector },
    );
  }

  private scroller(): Element {
    return this.document.scrollingElement ?? this.document.documentElement;
  }
}
