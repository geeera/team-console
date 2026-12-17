import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ExternalNavigation, GITHUB_CONNECTION_URL } from '@console/entities/github-connection';
import { NetworkStatus } from '@console/shared/api';
import { provideConsoleI18n } from '@console/shared/i18n';
import { INSTALLATION_REPOSITORIES_URL, type InstallationRepositoriesDto } from '@shared/contracts';
import { AddProjectLauncher } from './add-project-sheet';
import { GitHubRepositoriesLine } from './github-repositories-line';

const CONNECTED = {
  state: 'connected',
  login: 'geeera',
  connectedAt: '2026-09-28T10:00:00.000Z',
  appName: 'team-console-dev',
};
const NOT_CONNECTED = { state: 'not-connected', ownerLogin: 'geeera', appName: 'team-console-dev' };

const LIST: InstallationRepositoriesDto = {
  repositories: [
    { fullName: 'geeera/storify', private: true, registration: { state: 'none' } },
    { fullName: 'geeera/no-yml', private: true, registration: { state: 'none' } },
    {
      fullName: 'geeera/team-console',
      private: false,
      registration: { state: 'active', slug: 'team-console' },
    },
  ],
  partial: false,
  selectionUrl: 'https://github.com/settings/installations/1001',
};

async function settle(fixture: ComponentFixture<unknown>): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await fixture.whenStable();
  }
}

describe('GitHubRepositoriesLine (#1423 O2)', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<GitHubRepositoriesLine>;

  const button = (): HTMLButtonElement =>
    (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="overview-github-line"]',
    ) as HTMLButtonElement;
  const overlay = (): HTMLElement | null => document.querySelector('.cdk-overlay-container');

  async function render(connection: object): Promise<void> {
    TestBed.configureTestingModule({
      providers: [
        provideConsoleI18n(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: NetworkStatus, useValue: { online: signal(true) } },
        { provide: ExternalNavigation, useValue: { assign: vi.fn() } },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(GitHubRepositoriesLine);
    document.body.appendChild(fixture.nativeElement);
    await settle(fixture);
    http.expectOne(GITHUB_CONNECTION_URL).flush(connection);
    await settle(fixture);
  }

  afterEach(() => {
    fixture?.nativeElement.remove();
    overlay()?.remove();
    http.verify();
  });

  it('counts the repositories that can still be added, once the list is read', async () => {
    await render(CONNECTED);
    expect(button().textContent).toContain('Добавить проект с GitHub');
    http.expectOne(INSTALLATION_REPOSITORIES_URL).flush(LIST);
    await settle(fixture);
    expect(button().textContent?.replace(/\s+/g, ' ')).toContain('Доступны на GitHub: 2');
    expect(button().getAttribute('aria-haspopup')).toBe('dialog');
  });

  it('asks GitHub for nothing while it is not connected, and still offers to add a project', async () => {
    await render(NOT_CONNECTED);
    http.expectNone(INSTALLATION_REPOSITORIES_URL);
    expect(button().textContent).toContain('Добавить проект с GitHub');
  });

  it('opens the Add project sheet once, however often it is pressed', async () => {
    await render(NOT_CONNECTED);
    const launcher = TestBed.inject(AddProjectLauncher);
    button().click();
    button().click();
    await settle(fixture);
    expect(launcher.isOpen).toBe(true);
    const dialogs = document.querySelectorAll('[role="dialog"]');
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0]?.textContent).toContain('Добавить проект');
    expect(dialogs[0]?.querySelector('[data-testid="add-project-sheet"]')).not.toBeNull();
  });
});
