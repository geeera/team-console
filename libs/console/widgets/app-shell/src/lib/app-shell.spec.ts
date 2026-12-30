import { BreakpointObserver } from '@angular/cdk/layout';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { DOCUMENT } from '@angular/common';
import { ApplicationInitStatus, Component } from '@angular/core';
import { ComponentFixture, DeferBlockBehavior, DeferBlockState, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter, Router, withComponentInputBinding } from '@angular/router';
import { HEALTH_URL } from '@console/entities/app-info';
import { NEEDS_YOU_URL, PROJECTS_URL, ProjectsStore } from '@console/entities/project';
import { provideConsoleI18n } from '@console/shared/i18n';
import {
  CHUNK_RECOVERY_PLATFORM,
  CHUNK_RELOAD_MARK_KEY,
  CHUNK_RELOADS_MAX,
  type ChunkRecoveryPlatform,
} from '@console/shared/platform';
import { ActionBarItem } from '@console/shared/ui';
import { documentWithLocation } from '@console/shared/utils';
import {
  emptyPersistedState,
  memoryPersistedStateStorage,
  PERSISTED_STATE_STORAGE,
  PersistedStateStore,
} from '@console/shared/persisted-state';
import type { AccountMembershipListDto, AccountNoticeDto, AccountNoticeListDto } from '@shared/contracts';
import { BehaviorSubject, map, of } from 'rxjs';
import { AppShell, ROW_LEAVE_MS } from './app-shell';
import { shellAreaOf } from './shell-location';

// jsdom does no layout: the document's scroll position is faked below instead of by tall content.
@Component({ template: '<div></div>' })
class Tall {}

// The shell loads the notice lib lazily (#123), so its spec does not import it either.
const NOTICES_URL = '/api/v1/notices';

describe('shellAreaOf', () => {
  it('tells the spaces, the cross-project screens and the rest apart', () => {
    expect(shellAreaOf('/p/a/chat')).toBe('space');
    expect(shellAreaOf('/needs-you?x=1')).toBe('needs-you');
    expect(shellAreaOf('/notices')).toBe('notices');
    expect(shellAreaOf('/decisions?q=r2')).toBe('decisions');
    expect(shellAreaOf('/overview')).toBe('overview');
    expect(shellAreaOf('/analytics?project=tc&range=7d')).toBe('analytics');
    expect(shellAreaOf('/limits?runner=r1')).toBe('limits');
    expect(shellAreaOf('/settings/projects/new')).toBe('settings');
    expect(shellAreaOf('/admin/environment/production')).toBe('settings');
    expect(shellAreaOf('/nowhere')).toBe('other');
  });
});

describe('AppShell', () => {
  let fixture: ComponentFixture<AppShell>;
  let http: HttpTestingController;
  let router: Router;
  let state: PersistedStateStore;

  const root = (): HTMLElement => fixture.nativeElement as HTMLElement;

  /** What `GET /api/v1/notices` answers: a list, or a status (403 = a member, the default). */
  type NoticesAnswer = AccountNoticeListDto | number;

  /** `document`: the shell's own (to observe a reload); `manualDefer`: the spec drives the `@defer` blocks. */
  interface SetupOptions {
    readonly document?: Document;
    readonly manualDefer?: boolean;
    /** Where a screen whose chunk failed reloads to, and the tab's mark of the reload already spent (#1316). */
    readonly chunkPlatform?: ChunkRecoveryPlatform;
    /** Leave the first notices read pending; `setup` returns its request for the spec to answer. */
    readonly holdNotices?: boolean;
    /** Runs before `GET /api/v1/accounts` answers, e.g. to rest the pointer on a row. */
    readonly beforeAccounts?: () => void;
    /** What `GET /api/v1/accounts` answers the «Остановить всё» row (#1559); by default the caller owns nothing. */
    readonly accounts?: AccountMembershipListDto;
    /** A window that changes its width under the shell, in place of `wide`'s fixed answer. */
    readonly isNarrow?: BehaviorSubject<boolean>;
  }

  async function setup(
    wide: boolean,
    stored = JSON.stringify(emptyPersistedState()),
    notices: NoticesAnswer = 403,
    options: SetupOptions = {},
  ) {
    if (options.document !== undefined) {
      TestBed.overrideComponent(AppShell, {
        add: { providers: [{ provide: DOCUMENT, useValue: options.document }] },
      });
    }
    await TestBed.configureTestingModule({
      imports: [AppShell],
      deferBlockBehavior:
        options.manualDefer === true ? DeferBlockBehavior.Manual : DeferBlockBehavior.Playthrough,
      providers: [
        provideRouter(
          [
            { path: 'p/:slug/:section', component: Tall },
            {
              path: 'broken',
              loadComponent: () =>
                Promise.reject(new TypeError('Failed to fetch dynamically imported module: /chunk-x.js')),
            },
            { path: '**', component: Tall },
          ],
          withComponentInputBinding(),
        ),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideConsoleI18n(),
        { provide: PERSISTED_STATE_STORAGE, useValue: memoryPersistedStateStorage(stored) },
        {
          provide: BreakpointObserver,
          useValue: {
            isMatched: () => !wide,
            observe: () =>
              (options.isNarrow ?? of(!wide)).pipe(map((matches) => ({ matches, breakpoints: {} }))),
          },
        },
        ...(options.chunkPlatform === undefined
          ? []
          : [{ provide: CHUNK_RECOVERY_PLATFORM, useValue: options.chunkPlatform }]),
      ],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    http = TestBed.inject(HttpTestingController);
    router = TestBed.inject(Router);
    state = TestBed.inject(PersistedStateStore);

    const ready = TestBed.inject(ProjectsStore).ready();
    http.expectOne(PROJECTS_URL).flush([
      {
        slug: 'a',
        repo: 'g/a',
        displayName: 'Alpha',
        routineId: null,
        addedAt: '2026-09-29T00:00:00Z',
        archivedAt: null,
      },
    ]);
    await ready;

    fixture = TestBed.createComponent(AppShell);
    await fixture.whenStable();
    http.expectOne(NEEDS_YOU_URL).flush([{ project: 'a' }, { project: 'a' }]);
    // The inbox loads with its own chunk (#123), once the first screen has opened (#1316).
    await new Promise((resolve) => setTimeout(resolve));
    http.expectNone(NOTICES_URL);
    await router.navigateByUrl('/');
    const noticesRead = await vi.waitFor(() => http.expectOne(NOTICES_URL));
    const accountsRead = await vi.waitFor(() => http.expectOne('/api/v1/accounts'));
    options.beforeAccounts?.();
    accountsRead.flush(options.accounts ?? { accounts: [] });
    if (options.holdNotices === true) {
      return noticesRead;
    }
    if (typeof notices === 'number') {
      noticesRead.flush(
        { type: 'https://team-console/problems/account-owner-only', title: 'x', status: notices },
        { status: notices, statusText: 'Refused' },
      );
    } else {
      noticesRead.flush(notices);
    }
    // The counts land a microtask after the flush; give the signal a turn before the next render.
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
    return noticesRead;
  }

  afterEach(() => {
    // The environment mark asks where the app runs (#237); tests that do not look at it leave it unknown.
    http
      .match(HEALTH_URL)
      .forEach((request) => request.flush(null, { status: 502, statusText: 'Bad Gateway' }));
    http.verify();
  });

  it.each([
    [true, 'nav'],
    [false, 'header'],
  ] as const)(
    'marks a non-production environment in text in the %s layout (#237)',
    async (wide, landmark) => {
      await setup(wide);
      http.expectOne(HEALTH_URL).flush({ status: 'ok', environment: 'stage', version: '0.1.0' });
      // The environment lands a microtask after the flush.
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();

      const mark = root().querySelector(`${landmark} [data-testid="environment-mark"]`);
      expect(mark?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Окружение: Stage');
    },
  );

  describe('notices (#793 slice 5)', () => {
    const unread = (n: number): AccountNoticeListDto => ({
      notices: Array.from({ length: Math.min(n, 3) }, (_, i): AccountNoticeDto => ({
        id: `01M6YSNJ00000000000000000${i}`,
        accountId: '01M6YSNJ000000000000000001',
        kind: 'runner.scope_serving',
        payload: { projectSlug: 'alpha', trigger: 'created', runnerCount: 1 },
        createdAt: '2026-11-20T10:00:00.000Z',
        readAt: null,
      })),
      unreadCount: n,
    });

    it('a member sees no notices entry in either layout', async () => {
      await setup(true);
      expect(root().querySelector('[data-testid="sidebar-notices"]')).toBeNull();
    });

    it('wide: an owner gets the Notices row with the unread count named for assistive tech', async () => {
      await setup(true, undefined, unread(3));
      const row = root().querySelector('[data-testid="sidebar-notices"]') as HTMLElement;
      expect(row.textContent).toContain('Уведомления');
      expect(row.querySelector('.tc-sr-only')?.textContent?.trim()).toBe('3 непрочитанных уведомления');
    });

    it('caps the badge at 9+', async () => {
      await setup(true, undefined, unread(12));
      const row = root().querySelector('[data-testid="sidebar-notices"]') as HTMLElement;
      expect(row.querySelector('tc-roll')?.textContent).toContain('9+');
      expect(row.querySelector('.tc-sr-only')?.textContent?.trim()).toBe('12 непрочитанных уведомлений');
    });

    it('phone: the bell in the top bar leads to /notices and names the count', async () => {
      await setup(false, undefined, unread(1));
      const bell = root().querySelector('[data-testid="bar-notices"]') as HTMLAnchorElement;
      expect(bell.getAttribute('href')).toBe('/notices');
      expect(bell.getAttribute('aria-label')).toBe('1 непрочитанное уведомление');
    });

    it('phone: folded into «Ещё», the bell keeps its count in the menu name and asks for the dot (#1423 S8)', async () => {
      await setup(false, undefined, unread(3));
      const item = fixture.debugElement
        .query(By.css('[data-testid="bar-notices"]'))
        .injector.get(ActionBarItem);
      expect(item.label()).toBe('Уведомления (3)');
      expect(item.attention()).toBe('есть новые уведомления');
    });

    it('phone: with nothing unread the folded bell is plain and asks for no dot', async () => {
      await setup(false, undefined, { notices: [], unreadCount: 0 });
      const item = fixture.debugElement
        .query(By.css('[data-testid="bar-notices"]'))
        .injector.get(ActionBarItem);
      expect(item.label()).toBe('Уведомления');
      expect(item.attention()).toBeNull();
    });

    it('phone: with nothing unread the bell is a plain link to the list', async () => {
      await setup(false, undefined, { notices: [], unreadCount: 0 });
      const bell = root().querySelector('[data-testid="bar-notices"]') as HTMLAnchorElement;
      expect(bell.getAttribute('aria-label')).toBe('Открыть уведомления');
      expect(bell.querySelector('tc-count-badge')?.hasAttribute('hidden')).toBe(true);
    });

    it('a first read that fails shows no entry: the shell cannot tell an owner yet', async () => {
      await setup(true, undefined, 500);
      expect(root().querySelector('[data-testid="sidebar-notices"]')).toBeNull();
    });

    it('a refresh that fails later keeps the entry and hides the count rather than show a stale one', async () => {
      await setup(true, undefined, unread(2));
      const row = (): HTMLElement => root().querySelector('[data-testid="sidebar-notices"]') as HTMLElement;
      expect(row().querySelector('tc-count-badge')?.hasAttribute('hidden')).toBe(false);

      // The same lazy chunk the shell loaded; never a static import of it here (#123).
      const { NoticesStore } = await import('@console/entities/notice');
      const refreshed = TestBed.inject(NoticesStore).refresh();
      http.expectOne(NOTICES_URL).flush(null, { status: 500, statusText: 'Server Error' });
      await refreshed;
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();
      expect(row()).not.toBeNull();
      // The pill plays its exit (#248) before it is hidden; the count it carries is already 0, not the stale 2.
      expect(row().querySelector('tc-count-badge .tc-sr-only')?.textContent?.trim()).toBe(
        '0 непрочитанных уведомлений',
      );
    });
  });

  describe('«Остановить всё» (#1559)', () => {
    const accounts = (stoppedAt: string | null, isStopOffered = true): AccountMembershipListDto => ({
      accounts: [
        { id: '01M6YSNJ0000000000000000A1', slug: 'north', name: 'Север', role: 'owner', stoppedAt },
      ],
      isStopOffered,
    });
    const row = (): HTMLElement | null => root().querySelector('[data-testid="sidebar-stop"]');
    const stubStop = async () => {
      const open = vi.fn().mockResolvedValue(true);
      // The same lazy chunk the shell loads on the press.
      const { StopEverything } = await import('@console/features/stop-account');
      TestBed.overrideProvider(StopEverything, { useValue: { open } });
      return open;
    };

    it('shows no row while the console does not offer it, nor to a member', async () => {
      await setup(true, undefined, 403, { accounts: accounts(null, false) });
      expect(row()).toBeNull();
      expect(root().querySelector('.shell__stop')).toBeNull();
    });

    it('its place is kept only where this device saw the row last, and goes once it is not offered (#1689)', async () => {
      const seen = JSON.stringify({ ...emptyPersistedState(), showsStop: true });
      await setup(true, seen, 403, { accounts: accounts(null, false) });
      expect(state.showsStop()).toBe(false);
      expect(root().querySelector('.shell__stop')).toBeNull();
    });

    it('is remembered on the device once shown, so the next visit keeps its place from the start (#1689)', async () => {
      await setup(true, undefined, 403, { accounts: accounts(null) });
      expect(row()).not.toBeNull();
      expect(root().querySelector('.shell__stop--place')).toBeNull();
      expect(state.showsStop()).toBe(true);
    });

    it('never comes in under a press where no place is kept: it waits until the pointer has left (#1689)', async () => {
      const nav = () => root().querySelector('nav');
      await setup(true, undefined, 403, {
        accounts: accounts(null),
        beforeAccounts: () => {
          nav()?.dispatchEvent(new Event('pointerenter'));
          root()
            .querySelector('nav a[href="/decisions"]')
            ?.dispatchEvent(new Event('pointerover', { bubbles: true }));
        },
      });
      expect(state.showsStop()).toBe(true);
      expect(row()).toBeNull();
      nav()?.dispatchEvent(new Event('pointerleave'));
      await vi.waitFor(() => expect(row()).not.toBeNull());
    });

    it('wide: the last row opens the confirmation', async () => {
      const open = await stubStop();
      await setup(true, undefined, 403, { accounts: accounts(null) });
      const rows = [...root().querySelectorAll('nav tc-list-row')];
      expect(rows.at(-1)?.textContent).toContain('Остановить всё');
      row()?.click();
      await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
    });

    it('wide: stopped work leads to the stop page and says since when', async () => {
      await setup(true, undefined, 403, { accounts: accounts('2026-12-25T12:05:00.000Z', false) });
      const link = root().querySelector('a[href="/stop"]');
      expect(link?.getAttribute('aria-label')).toMatch(
        /^Работа остановлена \S.* в \d{2}:\d{2}\. Открыть подробности$/,
      );
      expect(row()?.textContent).toContain('Стоп');
      // Its own chunk, loaded only while something is stopped.
      await vi.waitFor(() =>
        expect(root().querySelector('main [data-testid="stopped-banner"]')?.textContent).toContain(
          'Новые задания не начинаются',
        ),
      );
    });

    it('phone: the row in «Меню» closes the sheet before the confirmation opens', async () => {
      const open = await stubStop();
      await setup(false, undefined, 403, { accounts: accounts(null) });
      root().querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')?.click();
      const inSheet = await vi.waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-testid="sheet-stop"]');
        if (found === null) {
          throw new Error('the sheet is not open yet');
        }
        return found;
      });
      let wasOpen = true;
      open.mockImplementation(() => {
        wasOpen = document.querySelector('[data-testid="sheet-stop"]') !== null;
        return Promise.resolve(true);
      });
      inSheet.click();
      await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
      expect(wasOpen).toBe(false);
    });
  });

  it('wide: a sidebar with the navigation, the switcher and Settings; the badge on Needs you', async () => {
    await setup(true);
    const nav = root().querySelector('nav[aria-label="Навигация"]') as HTMLElement;

    expect(nav).not.toBeNull();
    expect(nav.querySelector('tc-project-switcher')).not.toBeNull();
    expect(nav.textContent).toContain('Настройки');
    expect(nav.querySelector('tc-chip .tc-sr-only')?.textContent).toBe('Ждут вас: 2');
    expect(root().querySelector('header')).toBeNull();
  });

  it('wide: a switcher chunk that fails to load offers a reload instead of loading forever', async () => {
    const reload = vi.fn();
    await setup(true, undefined, 403, { document: documentWithLocation({ reload }), manualDefer: true });
    const [switcher] = await fixture.getDeferBlocks();
    await switcher?.render(DeferBlockState.Error);
    const projects = root().querySelector('.shell__projects') as HTMLElement;

    expect(projects.textContent).toContain('Не удалось загрузить проекты');
    expect(projects.querySelector('tc-project-switcher')).toBeNull();

    projects.querySelector<HTMLButtonElement>('[data-testid="sidebar-switcher-reload"]')?.click();

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a screen that did not load even after its automatic reloads shows an error state with a reload (#1316)', async () => {
    const load = vi.fn<(url: string) => void>();
    const spent = new Map<string, string>();
    await setup(true, undefined, 403, {
      chunkPlatform: {
        storage: {
          keys: () => [],
          read: (key) => spent.get(key) ?? null,
          write: () => true,
          remove: (key) => void spent.delete(key),
        },
        load,
      },
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    spent.set(CHUNK_RELOAD_MARK_KEY, String(CHUNK_RELOADS_MAX));
    const main = root().querySelector('main') as HTMLElement;

    await router.navigateByUrl('/broken').catch(() => false);
    await fixture.whenStable();

    expect(main.textContent).toContain('Не удалось открыть экран');
    expect(main.querySelector('router-outlet')).toBeNull();
    main.querySelector<HTMLButtonElement>('[data-testid="screen-reload"]')?.click();
    expect(load).toHaveBeenCalledExactlyOnceWith('/broken');

    await router.navigateByUrl('/elsewhere');
    await fixture.whenStable();
    expect(main.textContent).not.toContain('Не удалось открыть экран');
    expect(main.querySelector('router-outlet')).not.toBeNull();
    vi.restoreAllMocks();
  });

  it('phone: a top bar whose title opens the «Меню» sheet', async () => {
    await setup(false);

    expect(root().querySelector('nav[aria-label="Навигация"]')).toBeNull();
    const opener = root().querySelector('header button[aria-haspopup="dialog"]') as HTMLButtonElement;
    expect(opener.textContent).toContain('Консоль команды');

    opener.click();
    // The sheet is its own chunk, imported on the first tap (#123).
    const dialog = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('[role="dialog"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    await fixture.whenStable();
    // #1518 (P3-5): titled «Меню», not a second «Проекты» over the projects' own section.
    expect(dialog.querySelector('.tc-sheet__title')?.textContent?.trim()).toBe('Меню');
    expect(dialog.querySelector('tc-project-switcher')).not.toBeNull();
    expect(dialog.textContent).toContain('Добавить проект');
    dialog.querySelector<HTMLButtonElement>('.tc-sheet__close')?.click();
    await fixture.whenStable();
  });

  it('phone: the projects sheet gains «Лимиты» when the notices read lands while it is open (#1493)', async () => {
    const noticesRead = await setup(false, undefined, 403, { holdNotices: true });
    root().querySelector<HTMLButtonElement>('header button[aria-haspopup="dialog"]')?.click();
    const dialog = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('[role="dialog"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    await fixture.whenStable();
    expect(dialog.querySelector('[data-testid="sheet-limits"]')).toBeNull();
    expect(dialog.querySelector('[data-testid="sheet-notices"]')).toBeNull();

    noticesRead.flush({ notices: [], unreadCount: 0 });
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
    expect(dialog.querySelector('[data-testid="sheet-limits"]')).not.toBeNull();
    // #1518 (P3-5): the sheet lists what the sidebar lists, «Уведомления» included, in the sidebar's order.
    const rows = Array.from(dialog.querySelectorAll('tc-list-row [tc-row-title]'), (row) =>
      row.textContent?.trim(),
    );
    expect(rows.slice(0, 6)).toEqual([
      'Ждут вас',
      'Уведомления',
      'Решения',
      'Все проекты',
      'Аналитика',
      'Лимиты',
    ]);
    dialog.querySelector<HTMLButtonElement>('.tc-sheet__close')?.click();
    await fixture.whenStable();
  });

  it('phone: the projects sheet’s area rows are links, mark the open one, and a plain pick closes the sheet (#1548)', async () => {
    await setup(false);
    await router.navigateByUrl('/analytics');
    await fixture.whenStable();
    root().querySelector<HTMLButtonElement>('header button[aria-haspopup="dialog"]')?.click();
    const dialog = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('[role="dialog"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    await fixture.whenStable();

    const analytics = dialog.querySelector('[data-testid="sheet-analytics"] a');
    expect(analytics?.tagName).toBe('A');
    expect(analytics?.getAttribute('aria-current')).toBe('page');
    const decisions = dialog.querySelector('[data-testid="sheet-decisions"] a') as HTMLAnchorElement;
    expect(decisions.getAttribute('aria-current')).toBeNull();

    // A modified click opens a new tab: this one stays on /analytics with the sheet still open.
    decisions.addEventListener('click', (event) => event.preventDefault());
    decisions.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }));
    await fixture.whenStable();
    expect(router.url).toBe('/analytics');
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();

    // A plain click navigates and closes the sheet.
    decisions.click();
    await fixture.whenStable();
    expect(router.url).toBe('/decisions');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('records the scroll position of a project screen and restores it when the owner returns', async () => {
    await setup(true);
    await router.navigateByUrl('/p/a/questions');
    await fixture.whenStable();
    expect(state.activeSlug()).toBe('a');
    expect(state.projectState('a')?.lastPath).toBe('questions');

    // Only the document scrolls (#274): the position is the document's, recorded on the window's scroll.
    const page = document.scrollingElement ?? document.documentElement;
    Object.defineProperty(page, 'scrollTop', { value: 420, writable: true, configurable: true });
    try {
      window.dispatchEvent(new Event('scroll'));
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
      expect(state.scrollOf('a', 'questions')).toBe(420);

      await router.navigateByUrl('/needs-you');
      await fixture.whenStable();
      expect(page.scrollTop).toBe(0);

      await router.navigateByUrl('/p/a/questions');
      await fixture.whenStable();
      expect(page.scrollTop).toBe(420);
    } finally {
      delete (page as { scrollTop?: number }).scrollTop;
    }
  });

  it('keeps no place for the chat, which decides itself where it opens (#1643, #1555)', async () => {
    await setup(true);
    state.setScroll('a', 'chat', 426);
    const page = document.scrollingElement ?? document.documentElement;
    Object.defineProperty(page, 'scrollTop', { value: 0, writable: true, configurable: true });
    try {
      await router.navigateByUrl('/p/a/chat');
      await fixture.whenStable();
      expect(page.scrollTop).toBe(0);

      page.scrollTop = 90;
      window.dispatchEvent(new Event('scroll'));
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
      expect(state.scrollOf('a', 'chat')).toBe(426);
    } finally {
      delete (page as { scrollTop?: number }).scrollTop;
    }
  });

  it('does not record the position a sheet pins the page at', async () => {
    await setup(true);
    await router.navigateByUrl('/p/a/questions');
    await fixture.whenStable();
    const page = document.scrollingElement ?? document.documentElement;
    const frame = (): Promise<unknown> => new Promise((resolve) => requestAnimationFrame(resolve));
    Object.defineProperty(page, 'scrollTop', { value: 420, writable: true, configurable: true });
    try {
      window.dispatchEvent(new Event('scroll'));
      await frame();
      expect(state.scrollOf('a', 'questions')).toBe(420);

      // A sheet opens: the CDK pins <html> and its scroll position reads 0 until the sheet closes.
      page.setAttribute('data-tc-scroll-lock', '');
      page.scrollTop = 0;
      window.dispatchEvent(new Event('scroll'));
      await frame();
      expect(state.scrollOf('a', 'questions')).toBe(420);
    } finally {
      page.removeAttribute('data-tc-scroll-lock');
      delete (page as { scrollTop?: number }).scrollTop;
    }
  });

  // #1689: a row that arrived later pushed the links below it out from under a press.
  describe('the places of the owner’s rows', () => {
    const places = () => root().querySelectorAll('nav .shell__place').length;
    const turn = async () => {
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();
    };

    it('are kept until the read answers, then taken by the rows', async () => {
      const read = await setup(true, undefined, 403, { holdNotices: true });
      expect(places()).toBe(2);
      read.flush({ notices: [], unreadCount: 0 });
      await turn();
      expect(places()).toBe(0);
      expect(root().querySelector('[data-testid="sidebar-limits"]')).not.toBeNull();
      expect(state.ownsAccount()).toBe(true);
    });

    /** As a real pointer: the sidebar hears that it came in, and what it is over. */
    const pointAt = (selector: string) => {
      root().querySelector('nav')?.dispatchEvent(new Event('pointerenter'));
      root()
        .querySelector(selector)
        ?.dispatchEvent(new Event('pointerover', { bubbles: true }));
    };
    const pointAway = () => root().querySelector('nav')?.dispatchEvent(new Event('pointerleave'));
    const ROW = 'nav a[href="/decisions"] .tc-list-row__title';

    it('close at once for someone who owns no account', async () => {
      const read = await setup(true, undefined, 403, { holdNotices: true });
      expect(places()).toBe(2);
      read.flush(null, { status: 403, statusText: 'Forbidden' });
      await turn();
      expect(state.ownsAccount()).toBe(false);
      expect(places()).toBe(0);
    });

    it('stay while the pointer is on a row, and close shortly after it leaves', async () => {
      const read = await setup(true, undefined, 403, { holdNotices: true });
      pointAt(ROW);
      read.flush(null, { status: 403, statusText: 'Forbidden' });
      await turn();
      expect(places()).toBe(2);
      pointAway();
      await turn();
      // A finger's tap becomes a click only after the finger is gone.
      expect(places()).toBe(2);
      await vi.waitFor(() => expect(places()).toBe(0));
    });

    it('close at once while the pointer rests on no row: there is no press to protect', async () => {
      const read = await setup(true, undefined, 403, { holdNotices: true });
      pointAt('nav');
      read.flush(null, { status: 403, statusText: 'Forbidden' });
      await turn();
      expect(places()).toBe(0);
    });

    it('close shortly after the pointer moves from a row to an empty part of the sidebar', async () => {
      const read = await setup(true, undefined, 403, { holdNotices: true });
      pointAt(ROW);
      read.flush(null, { status: 403, statusText: 'Forbidden' });
      await turn();
      pointAt('nav .shell__place');
      await turn();
      expect(places()).toBe(2);
      await vi.waitFor(() => expect(places()).toBe(0));
    });

    it('stay while the pointer goes from one row to the next', async () => {
      const read = await setup(true, undefined, 403, { holdNotices: true });
      pointAt(ROW);
      read.flush(null, { status: 403, statusText: 'Forbidden' });
      await turn();
      pointAt('nav');
      pointAt('nav a[href="/overview"]');
      await new Promise((resolve) => setTimeout(resolve, ROW_LEAVE_MS + 100));
      await fixture.whenStable();
      expect(places()).toBe(2);
    });

    it('phone: the menu decides at opening, so its rows never close up under a finger', async () => {
      const sheetPlaces = () => document.querySelectorAll('.sheet__place').length;
      const open = async () => {
        root().querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')?.click();
        await vi.waitFor(() =>
          expect(document.querySelector('[data-testid="sheet-decisions"]')).not.toBeNull(),
        );
      };
      const read = await setup(false, undefined, 403, { holdNotices: true });
      await open();
      expect(sheetPlaces()).toBe(2);
      read.flush(null, { status: 403, statusText: 'Forbidden' });
      await turn();
      expect(sheetPlaces()).toBe(2);
      document
        .querySelector<HTMLElement>('[role="dialog"]')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
      await vi.waitFor(() => expect(document.querySelector('[data-testid="sheet-decisions"]')).toBeNull());
      await open();
      expect(sheetPlaces()).toBe(0);
    });

    it('are not there at all for someone the device knows to own no account', async () => {
      await setup(true, JSON.stringify({ ...emptyPersistedState(), ownsAccount: false }), 403, {
        holdNotices: true,
      });
      expect(places()).toBe(0);
    });

    it('close when the read failed and the device knows of no account, also after a navigation', async () => {
      await setup(true, undefined, 503);
      await turn();
      expect(places()).toBe(0);
      await router.navigateByUrl('/decisions');
      await fixture.whenStable();
      expect(places()).toBe(0);
      // A failure says nothing about ownership: the next visit waits for the answer again.
      expect(state.ownsAccount()).toBeUndefined();
    });

    it('stay when the read failed on a known owner’s device: the rows come back to them', async () => {
      await setup(true, JSON.stringify({ ...emptyPersistedState(), ownsAccount: true }), 503);
      await turn();
      expect(places()).toBe(2);
    });

    it('forget a pointer that was on a row when the sidebar went away', async () => {
      const isNarrow = new BehaviorSubject(false);
      const read = await setup(true, undefined, 403, { holdNotices: true, isNarrow });
      pointAt(ROW);
      isNarrow.next(true);
      await turn();
      isNarrow.next(false);
      await turn();
      expect(places()).toBe(2);
      read.flush(null, { status: 403, statusText: 'Forbidden' });
      await turn();
      expect(places()).toBe(0);
    });
  });
});
