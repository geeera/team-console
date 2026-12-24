import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { BreakpointObserver, type BreakpointState } from '@angular/cdk/layout';
import { ApplicationInitStatus, ErrorHandler, type Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { HEALTH_URL } from '@console/entities/app-info';
import {
  ENVIRONMENT_COPY_LOADER,
  EnvironmentCopy,
  loadEnvironmentCopyChunks,
  type EnvironmentCopyChunks,
} from '@console/entities/environment';
import { GITHUB_CONNECTION_URL, ExternalNavigation } from '@console/entities/github-connection';
import { PROJECTS_URL } from '@console/entities/project';
import { ENVIRONMENT_STATUS_URL, type EnvironmentStatusDto } from '@shared/environment';
import { NetworkStatus } from '@console/shared/api';
import { provideAppConfig } from '@console/shared/config';
import {
  ConsoleLanguage,
  LANGUAGE_STORAGE,
  memoryLanguageStorage,
  provideConsoleI18n,
  TranslocoService,
} from '@console/shared/i18n';
import { signal } from '@angular/core';
import { pickSelectOption, selectLabelOf, selectOptionsOf, selectValueOf } from '@console/shared/ui/testing';
import { BehaviorSubject } from 'rxjs';
import { settingsRoutes } from './settings.routes';

const CONNECTED = {
  state: 'connected',
  login: 'geeera',
  connectedAt: '2026-09-28T10:00:00.000Z',
  appName: 'team-console-dev',
};

/** Two api secrets missing on dev (#104); the Settings row counts them. */
const DEV_STATUS: EnvironmentStatusDto = {
  environment: 'dev',
  items: [
    { id: 'api/OWNER_EMAIL', status: 'missing', optional: false },
    { id: 'api/VAPID_PRIVATE_KEY', status: 'missing', optional: false },
    { id: 'api/TOKEN_ENCRYPTION_KEY', status: 'set', optional: false },
  ],
};

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    TestBed.tick();
  }
}

describe('SettingsPage', () => {
  let http: HttpTestingController;
  let harness: RouterTestingHarness;
  const online = signal(true);
  let languageStorage = memoryLanguageStorage();

  const root = (): HTMLElement => harness.routeNativeElement as HTMLElement;
  const text = (selector: string): string => root().querySelector(selector)?.textContent?.trim() ?? '';
  const overlay = (): HTMLElement => document.querySelector('.cdk-overlay-container') as HTMLElement;

  async function open(
    url: string,
    {
      connection = CONNECTED as object,
      environment = DEV_STATUS as object | number,
      copyLoader = undefined as (() => Promise<EnvironmentCopyChunks>) | undefined,
      extraProviders = [] as Provider[],
      projects = [] as object[] | number,
    } = {},
  ): Promise<void> {
    TestBed.configureTestingModule({
      providers: [
        provideConsoleI18n(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([{ path: 'settings', children: settingsRoutes }], withComponentInputBinding()),
        provideAppConfig({ name: 'Team Console', version: '0.1.0', builtAt: '2026-09-29T10:00:00.000Z' }),
        { provide: NetworkStatus, useValue: { online } },
        { provide: ExternalNavigation, useValue: { assign: vi.fn() } },
        { provide: LANGUAGE_STORAGE, useValue: languageStorage },
        { provide: ErrorHandler, useValue: { handleError } },
        ...(copyLoader === undefined ? [] : [{ provide: ENVIRONMENT_COPY_LOADER, useValue: copyLoader }]),
        ...extraProviders,
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    http = TestBed.inject(HttpTestingController);
    harness = await RouterTestingHarness.create();
    // Focus moves only inside the document: attach the harness so focus assertions mean something.
    document.body.appendChild(harness.fixture.nativeElement);
    // The route waits for the lazy env.* copy (an async guard), so wait for the navigation, not a number of ticks.
    await harness.navigateByUrl(url);
    await settle();
    const projectsReq = http.expectOne(PROJECTS_URL);
    if (typeof projects === 'number') {
      projectsReq.flush(null, { status: projects, statusText: 'Refused' });
    } else {
      projectsReq.flush(projects);
    }
    http.expectOne(GITHUB_CONNECTION_URL).flush(connection);
    await settle();
    http.expectOne(HEALTH_URL).flush({ environment: 'dev' });
    const status = http.expectOne(ENVIRONMENT_STATUS_URL);
    if (typeof environment === 'number') {
      status.flush(null, { status: environment, statusText: 'Refused' });
    } else {
      status.flush(environment);
    }
    await settle();
  }

  const handleError = vi.fn();

  beforeEach(() => {
    handleError.mockClear();
    online.set(true);
    languageStorage = memoryLanguageStorage();
  });

  afterEach(() => {
    harness?.fixture.nativeElement.remove();
    overlay()?.remove();
    http.verify();
  });

  it('has one h1, two groups of rows, the operator row and the build facts (#1531)', async () => {
    await open('/settings');

    expect(root().querySelectorAll('h1')).toHaveLength(1);
    expect(text('h1')).toBe('Настройки');
    expect(Array.from(root().querySelectorAll('h2')).map((h) => h.textContent?.trim())).toEqual([
      'Проекты',
      'Подключения',
      'Это устройство',
      'Обслуживание консоли',
    ]);
    expect(Array.from(root().querySelectorAll('h3.tc-kicker')).map((h) => h.textContent?.trim())).toEqual([
      'GitHub',
      'Приложение',
      'Уведомления',
    ]);
    const runners = root().querySelector('[data-testid="runners-entry"]') as HTMLElement;
    expect(runners.querySelector('a')?.getAttribute('href')).toBe('/settings/runners');
    expect(runners.querySelector('tc-icon')?.getAttribute('name')).toBe('server');
    expect(runners.textContent).toContain('Компьютеры, на которых команда выполняет задания');
    expect(text('[data-testid="gh-connected"] h3')).toBe('');
    // #1534: the card's own heading nests under the item's kicker (h3), rather than sitting beside it.
    expect(text('[data-testid="gh-connected"] h4')).toBe('Подключено как geeera');
    expect(text('[data-testid="app-built-at"]')).toBe('2026-09-29T10:00:00.000Z');
  });

  it('moves the two groups instead of recreating them when the viewport crosses the phone breakpoint (#1544 rework)', async () => {
    const state = new BehaviorSubject<BreakpointState>({ matches: false, breakpoints: {} });
    const observe = vi.fn(() => state.asObservable());
    await open('/settings', {
      extraProviders: [
        { provide: BreakpointObserver, useValue: { isMatched: () => state.value.matches, observe } },
      ],
    });

    const groupOrder = (): string[] =>
      Array.from(
        root().querySelectorAll('[data-testid="connections-group"], [data-testid="device-group"]'),
      ).map((el) => el.getAttribute('data-testid') ?? '');
    expect(groupOrder()).toEqual(['connections-group', 'device-group']);
    // The GitHub card renders only inside the connections group — a stable handle on that view.
    const connectionsCard = root().querySelector('[data-testid="gh-connected"]');
    const deviceGroup = root().querySelector('[data-testid="device-group"]');

    state.next({ matches: true, breakpoints: {} });
    await settle();

    expect(groupOrder()).toEqual(['device-group', 'connections-group']);
    // Still the same nodes — `@for`/`track` moved the existing views, it did not destroy and recreate them.
    expect(root().querySelector('[data-testid="gh-connected"]')).toBe(connectionsCard);
    expect(root().querySelector('[data-testid="device-group"]')).toBe(deviceGroup);
  });

  it('gives a page-sized title only to a group of two or more rows, and says "this device only" once', async () => {
    await open('/settings');

    const titled = Array.from(root().querySelectorAll('.settings__group-title'));
    expect(titled).toHaveLength(3);
    for (const title of titled) {
      const items = title.closest('section')?.querySelector('.settings__items')?.children.length ?? 0;
      expect(items, title.textContent ?? '').toBeGreaterThanOrEqual(2);
    }
    const device = root().querySelector('[data-testid="device-group"]') as HTMLElement;
    expect(device.getAttribute('aria-describedby')).toBe('settings-device-lead');
    expect(root().textContent?.match(/только на этом устройстве/g)).toHaveLength(1);
    // #1534: the group's aria-describedby is silent when focus lands straight on a radio, so each one carries it too.
    const skinRadios = root().querySelectorAll('[data-testid="skin-section"] input[type="radio"]');
    expect(skinRadios.length).toBeGreaterThan(0);
    for (const input of Array.from(skinRadios)) {
      expect(input.getAttribute('aria-describedby')).toBe('settings-device-lead');
    }
  });

  it('switches the language without a reload and remembers it on the device (#4, #125)', async () => {
    await open('/settings');
    const picker = (): HTMLElement =>
      root().querySelector('[data-testid="interface-language"]') as HTMLElement;
    // #1423 V8: seven languages are a kit Select, named by its field label, each name in its own tongue.
    expect(picker().getAttribute('role')).toBe('combobox');
    expect(root().querySelector(`label[for="${picker().id}"]`)?.textContent?.trim()).toBe('Выберите язык');
    expect((await selectOptionsOf(picker())).map((option) => option.label)).toEqual([
      'Русский',
      'English',
      'Українська',
      'Deutsch',
      'Español',
      'Polski',
      'Português',
    ]);
    expect(selectValueOf(picker())).toBe('ru');

    await pickSelectOption(picker(), 'en');
    // English is a lazy chunk (#123): the switch applies once it has loaded.
    await vi.waitFor(() => expect(TestBed.inject(TranslocoService).getActiveLang()).toBe('en'));
    await settle();
    expect(text('h1')).toBe('Settings');
    expect(Array.from(root().querySelectorAll('h2')).map((h) => h.textContent?.trim())).toEqual([
      'Projects',
      'Connections',
      'This device',
      'Console upkeep',
    ]);
    expect(languageStorage.value).toBe('en');
    expect(selectValueOf(picker())).toBe('en');
    expect(selectLabelOf(picker())).toBe('English');
    expect(picker().querySelector('.tc-select__value')?.getAttribute('lang')).toBe('en');

    // And back: every language is named in its own tongue, whatever the active one.
    expect((await selectOptionsOf(picker()))[0]?.label).toBe('Русский');
    await pickSelectOption(picker(), 'ru');
    await settle();
    expect(text('h1')).toBe('Настройки');
    expect(languageStorage.value).toBe('ru');
  });

  it('puts the picker back on the active language when the chosen one could not load', async () => {
    await open('/settings');
    // `use` keeps the language as it is when its dictionary cannot load.
    vi.spyOn(TestBed.inject(ConsoleLanguage), 'use').mockResolvedValue(undefined);
    const picker = root().querySelector('[data-testid="interface-language"]') as HTMLElement;

    await pickSelectOption(picker, 'uk');
    await settle();

    expect(selectValueOf(picker)).toBe('ru');
    expect(selectLabelOf(picker)).toBe('Русский');
  });

  it("ends with the console operator's row, which opens /admin/environment with the missing count (#750)", async () => {
    await open('/settings');

    const section = root().querySelector('[data-testid="env-section"]') as HTMLElement;
    expect(section.querySelector('h2')?.textContent?.trim()).toBe('Обслуживание консоли');
    const row = section.querySelector('[data-testid="env-entry"] a') as HTMLAnchorElement;
    expect(row.getAttribute('href')).toBe('/admin/environment/dev');
    expect(row.textContent).toContain('Окружение консоли');
    expect(row.textContent).toContain('dev · ключи и адреса, без которых консоль не работает');
    expect(row.textContent).not.toContain('Worker');
    expect(text('[data-testid="env-entry-chip"]')).toBe('Не задано: 2');
    // The last group, right above the version line: nothing above it moves when it appears.
    const sections = Array.from(root().querySelectorAll('section.settings__group'));
    expect(sections[sections.length - 1]).toBe(section);
  });

  it('says "All set" when nothing is missing', async () => {
    await open('/settings', {
      environment: { environment: 'dev', items: [{ id: 'api/OWNER_EMAIL', status: 'set', optional: false }] },
    });
    expect(text('[data-testid="env-entry-chip"]')).toBe('Всё задано');
  });

  it('shows no operator section to a sign-in the status call refuses (403): no environment row at all', async () => {
    await open('/settings', { environment: 403 });
    expect(root().querySelector('[data-testid="env-section"]')).toBeNull();
    expect(root().querySelector('[data-testid="env-entry"]')).toBeNull();
    expect(root().textContent).not.toContain('Обслуживание консоли');
  });

  it('waits for a slow env.* copy chunk before Settings renders (the guard is awaited, not timed)', async () => {
    await open('/settings', {
      copyLoader: async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return loadEnvironmentCopyChunks();
      },
    });
    expect(text('[data-testid="env-entry-chip"]')).toBe('Не задано: 2');
  });

  it('shows a readable error with Try again, never raw env.* keys, when the copy chunk cannot load', async () => {
    const chunkError = new Error('Failed to fetch dynamically imported module');
    let fail = true;
    await open('/settings', {
      copyLoader: async () => {
        if (fail) {
          throw chunkError;
        }
        return loadEnvironmentCopyChunks();
      },
    });

    expect(handleError).toHaveBeenCalledWith(chunkError);
    const failed = root().querySelector('[data-testid="env-copy-failed"]') as HTMLElement;
    expect(failed.getAttribute('role')).toBe('alert');
    expect(failed.textContent).toContain('Настройка окружения не открылась');
    expect(root().textContent).not.toMatch(/env\.[a-z]/);
    // The rest of Settings is untouched.
    expect(text('h1')).toBe('Настройки');

    fail = false;
    (failed.querySelector('button') as HTMLButtonElement).click();
    // Try again imports the real chunks (file reads under vitest), which a fixed number of ticks does not cover on a
    // loaded CI machine (#947): wait on the load itself — `ready()` hands back the promise the click started.
    expect(await TestBed.inject(EnvironmentCopy).ready()).toBe(true);
    await settle();
    expect(root().querySelector('[data-testid="env-copy-failed"]')).toBeNull();
    expect(text('[data-testid="env-entry-chip"]')).toBe('Не задано: 2');
  });

  it('lists every active project, each leading to its own settings, and offers Add project (#1547 P1-4)', async () => {
    await open('/settings', {
      projects: [
        {
          slug: 'tc',
          repo: 'geeera/tc',
          displayName: 'Team Console',
          routineId: null,
          addedAt: '2026-09-29T00:00:00Z',
          archivedAt: null,
        },
        {
          slug: 'archived',
          repo: 'geeera/archived',
          displayName: 'Archived one',
          routineId: null,
          addedAt: '2026-09-29T00:00:00Z',
          archivedAt: '2026-10-01T00:00:00Z',
        },
      ],
    });

    const rows = Array.from(root().querySelectorAll('[data-testid="project-entry"]'));
    expect(rows.map((row) => row.textContent?.trim())).toEqual(['Team Consolegeeera/tc']);
    expect(rows[0]?.querySelector('a')?.getAttribute('href')).toBe('/settings/projects/tc');

    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    (root().querySelector('[data-testid="settings-add-project"]') as HTMLButtonElement).click();
    expect(navigate).toHaveBeenCalledWith('/overview#add-project');
  });

  it('shows an empty state with no active project', async () => {
    await open('/settings');

    expect(root().querySelector('[data-testid="projects-list"]')).toBeNull();
    expect(root().textContent).toContain('Проектов пока нет');
  });

  it('shows an error state with Try again when the project list fails to load', async () => {
    await open('/settings', { projects: 502 });

    expect(root().querySelector('[data-testid="projects-list"]')).toBeNull();
    expect(root().textContent).toContain('Не удалось загрузить проекты');
    (root().querySelector('[data-testid="projects-retry"]') as HTMLButtonElement).click();
    http.expectOne(PROJECTS_URL).flush([]);
    await settle();
    expect(root().textContent).toContain('Проектов пока нет');
  });

  it('the callback’s wrong-account outcome names both logins and drops the query', async () => {
    await open('/settings?github=wrong-account&login=octocat', {
      connection: { state: 'not-connected', ownerLogin: 'geeera', appName: 'team-console-dev' },
    });
    await settle();

    const error = root().querySelector('[data-testid="gh-error"]') as HTMLElement;
    expect(error.getAttribute('role')).toBe('alert');
    expect(error.textContent).toContain('На GitHub был выбран аккаунт octocat');
    expect(error.textContent).toContain('аккаунту владельца, geeera');
    expect(TestBed.inject(Router).url).toBe('/settings');
  });

  it('the callback’s user-id-changed outcome keeps the connection and says to disconnect first (#890)', async () => {
    await open('/settings?github=user-id-changed', {
      connection: {
        state: 'connected',
        login: 'geeera',
        connectedAt: '2026-09-28T10:00:00.000Z',
        appName: 'team-console-dev',
      },
    });
    await settle();

    expect(text('[data-testid="gh-user-id-changed"]')).toContain('Это другой аккаунт GitHub');
    expect(root().querySelector('[data-testid="gh-connected"]')).not.toBeNull();
    expect(TestBed.inject(Router).url).toBe('/settings');
  });

  it('the callback’s generic failed outcome has its own copy (#92)', async () => {
    await open('/settings?github=failed', {
      connection: { state: 'not-connected', ownerLogin: 'geeera', appName: 'team-console-dev' },
    });
    await settle();

    expect(text('[data-testid="gh-error"]')).toContain('GitHub не подтвердил подключение');
  });
});
