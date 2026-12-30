import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router, withComponentInputBinding } from '@angular/router';
import { HEALTH_URL } from '@console/entities/app-info';
import { NEEDS_YOU_URL, PROJECTS_URL, ProjectsStore } from '@console/entities/project';
import { AccessSession, PAGE_LOCATION } from '@console/shared/api';
import { provideAppConfig } from '@console/shared/config';
import { provideConsoleI18n } from '@console/shared/i18n';
import { DeviceReader, READER_KEY, READER_UNCONFIRMED_KEY } from '@console/shared/platform';
import { Sheet } from '@console/shared/ui';
import {
  emptyPersistedState,
  memoryPersistedStateStorage,
  PERSISTED_STATE_STORAGE,
  PersistedStateStore,
} from '@console/shared/persisted-state';
import { ProjectDto, isReservedSlug } from '@shared/contracts';
import { App } from './app';
import { appRoutes } from './app.routes';
import { READER_CHANGE_PLATFORM, ReaderChanges } from './reader-change';
import { ReaderHandover } from './reader-handover';
import { projectExists } from './shell.guards';

const project = (slug: string, archivedAt: string | null = null): ProjectDto => ({
  slug,
  repo: `geeera/${slug}`,
  displayName: slug.toUpperCase(),
  routineId: null,
  addedAt: '2026-09-29T00:00:00.000Z',
  archivedAt,
});

describe('appRoutes', () => {
  it('puts the guarded project space before its not-found fallback on the same path', () => {
    const spaceRoutes = appRoutes.filter((route) => route.path === 'p/:slug');

    expect(spaceRoutes).toHaveLength(2);
    expect(spaceRoutes[0]?.canMatch).toEqual([projectExists]);
    expect(spaceRoutes[1]?.canMatch).toBeUndefined();
    expect(spaceRoutes[1]?.data).toEqual({ reason: 'project' });
    expect(appRoutes.at(-1)?.path).toBe('**');
  });

  // ADR 0008 decision 1: no project or account slug may take a top-level console route's name.
  it('uses only reserved slugs as top-level segments', () => {
    const segments = appRoutes
      .map((route) => route.path?.split('/')[0] ?? '')
      .filter((segment) => segment !== '' && segment !== '**');

    expect(segments).toEqual(
      expect.arrayContaining(['p', 'needs-you', 'notices', 'overview', 'analytics', 'limits', 'settings']),
    );
    expect(segments.filter((segment) => !isReservedSlug(segment))).toEqual([]);
  });
});

describe('App', () => {
  let fixture: ComponentFixture<App>;
  let http: HttpTestingController;
  let router: Router;
  let pageLocation: { href: string; assigned: string[]; assign(url: string): void };

  // Pay the one-time costs (App JIT compile, Vite transform of each lazy route chunk) here, not in whichever
  // test runs first: that is what timed out #237. Cold CI transforms can exceed the 10s default hook budget.
  const WARMUP_TIMEOUT_MS = 30_000;
  beforeAll(async () => {
    await TestBed.configureTestingModule({ imports: [App] }).compileComponents();
    await Promise.all(
      appRoutes.flatMap((route) => [route.loadComponent?.(), route.loadChildren?.()]).filter(Boolean),
    );
  }, WARMUP_TIMEOUT_MS);

  beforeEach(() => {
    pageLocation = {
      href: 'https://console.test/p/a/questions',
      assigned: [],
      assign(url) {
        this.assigned.push(url);
      },
    };
  });

  const root = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const text = (selector: string): string => root().querySelector(selector)?.textContent?.trim() ?? '';

  async function boot(
    url: string,
    stored = JSON.stringify(emptyPersistedState()),
    list = [project('a'), project('b')],
  ) {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideRouter(appRoutes, withComponentInputBinding()),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideConsoleI18n(),
        provideAppConfig({ name: 'Team Console', version: '0.0.0', builtAt: 'local' }),
        { provide: PERSISTED_STATE_STORAGE, useValue: memoryPersistedStateStorage(stored) },
        { provide: PAGE_LOCATION, useValue: pageLocation },
        {
          provide: READER_CHANGE_PLATFORM,
          useValue: { reload: () => undefined, loadHandover: async () => ReaderHandover },
        },
      ],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    http = TestBed.inject(HttpTestingController);
    router = TestBed.inject(Router);
    fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    http.expectOne(NEEDS_YOU_URL).flush([{ project: 'b' }]);

    // The guards await this same load; answering it first keeps every navigation below synchronous enough.
    const ready = TestBed.inject(ProjectsStore).ready();
    http.expectOne(PROJECTS_URL).flush(list);
    await ready;

    await router.navigateByUrl(url);
    await fixture.whenStable();
  }

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    // The question lists (#16) and the sprint board (#18) read on their own; these routing tests do not look at them.
    http
      .match(NEEDS_YOU_URL)
      .forEach((request) => request.flush({ items: [], projects: [], omittedProjects: [] }));
    http
      .match((request) => request.url.endsWith('/questions'))
      .forEach((request) => request.flush({ items: [] }));
    http.match((request) => request.url.endsWith('/sprint')).forEach((request) => request.flush(null));
    // A project space reads its team status for the paused banner (#114); not what these tests look at.
    http
      .match((request) => request.url.endsWith('/team/status'))
      .forEach((request) => request.flush({}, { status: 503, statusText: 'Service Unavailable' }));
    // The board reads the project's jobs and the accounts for runner names on every tracker (#775); not looked at here.
    http
      .match((request) => request.url.endsWith('/jobs') || request.url === '/api/v1/accounts')
      .forEach((request) => request.flush({}, { status: 503, statusText: 'Service Unavailable' }));
    // The chat reads its thread and the PM's turn (#17), its rail the team's run (#1643); the routing tests do not look.
    http
      .match((request) => /\/(chat(\/status)?|orchestration\/run)$/.test(request.url))
      .forEach((request) => request.flush({}, { status: 503, statusText: 'Service Unavailable' }));
    // The shell reads the owner's notices for its bell (#793); the routing tests do not look.
    http
      .match('/api/v1/notices')
      .forEach((request) => request.flush({}, { status: 403, statusText: 'Forbidden' }));
    // The window title and the environment mark ask where the app runs (#237); the routing tests do not look.
    http
      .match(HEALTH_URL)
      .forEach((request) => request.flush(null, { status: 502, statusText: 'Bad Gateway' }));
    http.verify();
  });

  it.each([
    ['stage', 'Team Console Stage'],
    ['dev', 'Team Console Dev'],
    ['production', 'Team Console'],
  ] as const)(
    'names the window and the Home Screen title after the %s Worker (#237)',
    async (environment, name) => {
      await boot('/');
      http.expectOne(HEALTH_URL).flush({ status: 'ok', environment, version: '0.1.0' });
      // The environment lands a microtask after the flush.
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();

      // The first visit lands on Needs you (#1517: the window title names the screen).
      expect(document.title).toBe(`Ждут вас — ${name}`);
      expect(document.querySelector('meta[name="apple-mobile-web-app-title"]')?.getAttribute('content')).toBe(
        name,
      );
      const marks = root().querySelectorAll('[data-testid="environment-mark"]');
      expect(marks).toHaveLength(environment === 'production' ? 0 : 1);
    },
  );

  it('sends the first visit to the cross-project inbox and later visits to the last place', async () => {
    await boot('/');
    expect(router.url).toBe('/needs-you');

    await router.navigateByUrl('/p/b/board');
    await fixture.whenStable();
    expect(TestBed.inject(PersistedStateStore).activeSlug()).toBe('b');

    await router.navigateByUrl('/');
    await fixture.whenStable();
    expect(router.url).toBe('/p/b/board');
  });

  it('opens a project space at its default section with the tabs and the sidebar', async () => {
    await boot('/p/a');

    expect(router.url).toBe('/p/a/questions');
    expect(text('h1')).toBe('A');
    expect(root().querySelector('nav[aria-label="Разделы"]')).not.toBeNull();
    // The switcher's own chunk loads once the screen has opened (#1316).
    await vi.waitFor(() =>
      expect(root().querySelectorAll('nav[aria-label="Навигация"] tc-project-switcher')).toHaveLength(1),
    );
  });

  it('shows the shared error block with a way back for an unknown or archived slug, keeping the URL', async () => {
    await boot('/p/nowhere/chat', undefined, [project('a'), project('old', '2026-09-30T00:00:00.000Z')]);
    expect(router.url).toBe('/p/nowhere/chat');
    expect(root().querySelector('[role="alert"]')?.textContent).toContain('Проект не найден');
    expect(root().querySelector('[data-testid="not-found-back"]')?.getAttribute('href')).toBe('/');

    await router.navigateByUrl('/p/old');
    await fixture.whenStable();
    expect(router.url).toBe('/p/old');
    expect(root().querySelector('[role="alert"]')?.textContent).toContain('Проект не найден');
  });

  it('renders the route-not-found variant for any other unknown URL', async () => {
    await boot('/nowhere');

    expect(router.url).toBe('/nowhere');
    expect(root().querySelector('[role="alert"]')?.textContent).toContain('Такой страницы нет');
  });

  it('with no projects, the inbox is the empty state that points to All projects (#194)', async () => {
    await boot('/', undefined, []);

    expect(router.url).toBe('/needs-you');
    expect(root().querySelector('[data-testid="no-projects"] a')?.getAttribute('href')).toBe(
      '/overview#add-project',
    );
  });

  it('sends the old New project address to All projects with the Add project sheet open (#194, #1423 O2)', async () => {
    await boot('/settings/projects/new');

    // The fragment is consumed by All projects (it opens the sheet) and dropped from the address.
    expect(router.url).toBe('/overview');
    // The sheet lives in the CDK overlay, outside the app's root.
    expect(
      document
        .querySelector('[data-testid="add-project-sheet"] [data-testid="github-repositories"] h3')
        ?.textContent?.trim(),
    ).toBe('Доступны на GitHub');
    http
      .match((request) => request.url.endsWith('/github/connection'))
      .forEach((request) =>
        request.flush({ state: 'not-connected', ownerLogin: 'geeera', appName: 'team-console-local' }),
      );
    http
      .match((request) => request.url.includes('/api/v1/overview'))
      .forEach((request) => request.flush({ projects: [], merged: null, checkedAt: '2026-10-05T12:00:00Z' }));
  });

  // The chat tab is on since #17 (`CHAT_TAB_ENABLED`, #203): the deep link of a `pm-reply` push opens the thread.
  it('opens /chat as the project chat with no error screen', async () => {
    await boot('/p/a/chat');

    expect(router.url).toBe('/p/a/chat');
    expect(text('h1')).toBe('A');
    expect(root().querySelector('tc-chat-thread')).not.toBeNull();
    expect(root().querySelector('[role="alert"]')).toBeNull();
  });

  it('a project with a saved last section of `chat` opens the chat on app start (#17)', async () => {
    const stored = JSON.stringify({
      ...emptyPersistedState(),
      activeSlug: 'a',
      projects: { a: { lastPath: 'chat', scroll: {}, chatDraft: '' } },
    });
    await boot('/', stored);

    expect(router.url).toBe('/p/a/chat');
    expect(TestBed.inject(PersistedStateStore).projectState('a')?.lastPath).toBe('chat');
  });

  it('replaces the screens with the expired-session state, whose button signs in on the same page (#284)', async () => {
    await boot('/p/a/questions');
    TestBed.inject(AccessSession).markExpired();
    await fixture.whenStable();

    expect(root().querySelector('tc-app-shell')).toBeNull();
    const state = root().querySelector('[data-testid="session-expired"]');
    expect(state?.querySelector('[role="alert"]')?.textContent).toContain('Сессия истекла — войдите снова');
    expect(text('h1')).toBe('Сессия истекла — войдите снова');

    (state?.querySelector('[data-testid="session-sign-in"]') as HTMLButtonElement).click();
    expect(pageLocation.assigned).toHaveLength(1);
    expect(new URL(pageLocation.assigned[0] ?? '').searchParams.get('ngsw-bypass')).toBe('1');
  });

  it('writes what was changed and asks who is next once the session expires: it may be another person (#1689)', async () => {
    localStorage.setItem(READER_KEY, 'a'.repeat(32));
    await boot('/p/a/questions');
    const flushed = vi.spyOn(TestBed.inject(PersistedStateStore), 'flush');
    const unconfirmed = vi.spyOn(TestBed.inject(DeviceReader), 'unconfirm');
    TestBed.inject(AccessSession).markExpired();
    await fixture.whenStable();
    expect(localStorage.getItem(READER_UNCONFIRMED_KEY)).not.toBeNull();
    expect(flushed.mock.invocationCallOrder[0]).toBeLessThan(unconfirmed.mock.invocationCallOrder[0] ?? 0);
  });

  it('draws no screen and no sheet once another person signed in, until the page has loaded again', async () => {
    await boot('/p/a/questions');
    const pending = TestBed.inject(Sheet).confirm({ title: 'Приостановить?', message: 'Точно?' });
    await fixture.whenStable();
    TestBed.inject(DeviceReader).change.set({ from: 'a'.repeat(32), to: 'b'.repeat(32), isAnswered: true });
    await fixture.whenStable();
    expect(TestBed.inject(Sheet).hasOpen()).toBe(false);
    await expect(pending).resolves.toBe(false);
    expect(root().querySelector('tc-app-shell')).toBeNull();
    expect(root().querySelector('[data-testid="reader-handover"]')?.textContent).toContain('Загрузка…');
  });

  it('offers the sign-in instead when the page may not load again by itself', async () => {
    await boot('/p/a/questions');
    TestBed.inject(DeviceReader).change.set({ from: 'a'.repeat(32), to: 'b'.repeat(32), isAnswered: true });
    TestBed.inject(ReaderChanges).isStopped.set(true);
    await fixture.whenStable();
    expect(root().querySelector('[data-testid="session-sign-in"]')).not.toBeNull();
  });

  it('closes every open sheet once the session expires and puts focus on the sign-in (#367)', async () => {
    await boot('/p/a/questions');
    document.body.appendChild(root());
    const sheet = TestBed.inject(Sheet);
    const pending = sheet.confirm({ title: 'Приостановить?', message: 'Точно?' });
    await fixture.whenStable();
    expect(sheet.hasOpen()).toBe(true);

    TestBed.inject(AccessSession).markExpired();
    await fixture.whenStable();

    expect(sheet.hasOpen()).toBe(false);
    expect(document.querySelector('.cdk-overlay-container tc-sheet-container')).toBeNull();
    await expect(pending).resolves.toBe(false);
    expect(document.activeElement).toBe(root().querySelector('[data-testid="session-sign-in"]'));
    root().remove();
  });
});
