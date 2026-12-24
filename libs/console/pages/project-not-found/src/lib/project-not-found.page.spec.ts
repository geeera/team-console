import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { PROJECTS_URL, ProjectsStore } from '@console/entities/project';
import { provideConsoleI18n } from '@console/shared/i18n';
import { ProjectNotFoundPage } from './project-not-found.page';

describe('ProjectNotFoundPage', () => {
  async function open(url: string) {
    await TestBed.configureTestingModule({
      providers: [
        provideRouter(
          [
            {
              path: 'p/:slug',
              component: ProjectNotFoundPage,
              data: { reason: 'project' },
              children: [{ path: '**', children: [] }],
            },
            { path: '**', component: ProjectNotFoundPage, data: { reason: 'route' } },
          ],
          withComponentInputBinding(),
        ),
        provideConsoleI18n(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const harness = await RouterTestingHarness.create(url);
    return { root: harness.routeNativeElement as HTMLElement, router: TestBed.inject(Router) };
  }

  it('names the missing project, keeps the URL and links back to the root', async () => {
    const { root, router } = await open('/p/ghost/chat');

    expect(router.url).toBe('/p/ghost/chat');
    const alert = root.querySelector('[role="alert"]') as HTMLElement;
    expect(alert.textContent).toContain('Проект не найден');
    expect(alert.textContent).toContain('«ghost»');
    expect(root.querySelector('[data-testid="not-found-back"]')?.getAttribute('href')).toBe('/');
    expect(root.querySelectorAll('h1')).toHaveLength(1);
  });

  it('is a start-aligned state with a neutral glyph and a secondary way back (#1549)', async () => {
    const { root } = await open('/p/ghost/board');

    const block = root.querySelector('tc-state-block') as HTMLElement;
    expect(block.classList).toContain('tc-state-block--start');
    expect(block.classList).toContain('tc-state-block--custom-icon');
    const back = root.querySelector('[data-testid="not-found-back"]') as HTMLElement;
    expect(back.classList).toContain('tc-button--secondary');
    expect(back.classList).not.toContain('tc-button--primary');
  });

  it('offers the project list for an unknown project once projects are known, outside the alert', async () => {
    const { root } = await open('/p/ghost/board');
    const store = TestBed.inject(ProjectsStore);
    const ready = store.ready();
    TestBed.inject(HttpTestingController)
      .expectOne(PROJECTS_URL)
      .flush([
        {
          slug: 'team-console',
          repo: 'geeera/team-console',
          displayName: 'team-console',
          routineId: null,
          addedAt: '2026-09-29T00:00:00.000Z',
          archivedAt: null,
        },
      ]);
    await ready;
    await new Promise((resolve) => setTimeout(resolve, 0));
    TestBed.inject(HttpTestingController)
      .match(() => true)
      .forEach((request) => request.flush(null));

    const projects = root.querySelector('[data-testid="not-found-projects"]') as HTMLElement;
    expect(projects.textContent).toContain('team-console');
    expect(projects.closest('[role="alert"]')).toBeNull();
    expect(root.querySelectorAll('h1')).toHaveLength(1);
  });

  it('has a route variant for any other unknown URL', async () => {
    const { root } = await open('/nowhere/at/all');

    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Такой страницы нет');
  });

  it('rings an archived project’s notification arrival and leads back to Needs you', async () => {
    const { root } = await open('/p/oldmap/questions#7');
    await new Promise((resolve) => setTimeout(resolve, 0));

    const block = root.querySelector('tc-state-block') as HTMLElement;
    expect(block.textContent).toContain('Его уведомления ведут сюда');
    expect(block.textContent).not.toContain('oldmap');
    expect(block.classList).toContain('tc-arrival');
    expect(document.activeElement).toBe(block);
    expect(root.querySelector('[data-testid="not-found-back"]')?.getAttribute('href')).toBe('/needs-you');
  });

  it('keeps the plain wording for a fragment that is not an issue number', async () => {
    const { root } = await open('/p/oldmap/questions#abc');
    expect(root.textContent).toContain('«oldmap»');
    expect(root.querySelector('tc-state-block')?.classList).not.toContain('tc-arrival');
  });
});
