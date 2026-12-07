import { BreakpointObserver } from '@angular/cdk/layout';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { BOARD_FIXTURE } from '@console/entities/design-board';
import { PROJECTS_URL, ProjectsStore } from '@console/entities/project';
import { provideConsoleI18n } from '@console/shared/i18n';
import { memoryPersistedStateStorage, PERSISTED_STATE_STORAGE } from '@console/shared/persisted-state';
import { designBoardUrlOf } from '@shared/contracts';
import { of } from 'rxjs';
import { ProjectSpacePage } from './project-space.page';
import { projectSpaceChildRoutes } from './project-space.routes';

const textOf = (element: Element | null | undefined): string =>
  element?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

describe('ArtifactsSectionPage, the design canvas (#780 S5)', () => {
  async function setup(url: string) {
    await TestBed.configureTestingModule({
      providers: [
        provideRouter(
          [{ path: 'p/:slug', component: ProjectSpacePage, children: projectSpaceChildRoutes }],
          withComponentInputBinding(),
        ),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideConsoleI18n(),
        { provide: PERSISTED_STATE_STORAGE, useValue: memoryPersistedStateStorage() },
        {
          provide: BreakpointObserver,
          useValue: { isMatched: () => false, observe: () => of({ matches: false, breakpoints: {} }) },
        },
      ],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const http = TestBed.inject(HttpTestingController);
    const ready = TestBed.inject(ProjectsStore).ready();
    http.expectOne(PROJECTS_URL).flush([
      {
        slug: 'tc',
        repo: 'geeera/tc',
        displayName: 'Team Console',
        routineId: null,
        addedAt: '2026-09-29T00:00:00Z',
        archivedAt: null,
      },
    ]);
    await ready;
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    const root = harness.routeNativeElement as HTMLElement;
    const settle = async (): Promise<void> => {
      for (let index = 0; index < 5; index += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      harness.detectChanges();
      await harness.fixture.whenStable();
    };
    await settle();
    const query = (selector: string): HTMLElement | null => root.querySelector(selector);
    const answer = async (board: unknown): Promise<void> => {
      http.expectOne(designBoardUrlOf('tc')).flush(board);
      await settle();
    };
    return { harness, http, root, settle, query, answer };
  }

  afterEach(() => {
    // The space's other reads (needs-you counts, team status) are not this page's business.
    TestBed.inject(HttpTestingController).match(() => true);
  });

  it('shows the canvas, not a list: «Загружаем холст…» while the board reads', async () => {
    const { query } = await setup('/p/tc/artifacts');
    expect(query('tc-design-canvas')).not.toBeNull();
    expect(textOf(query('[data-testid="canvas-loading"]'))).toBe('Загружаем холст…');
    expect(query('[data-testid="artifact"]')).toBeNull();
  });

  it('draws one frame per design feature once the board arrives', async () => {
    const { root, answer } = await setup('/p/tc/artifacts');
    await answer(BOARD_FIXTURE);
    const frames = [...root.querySelectorAll('[data-testid="canvas-frame"]')].map((frame) =>
      frame.getAttribute('data-issue'),
    );
    expect(frames).toEqual(['781', '688', '1042', '277']);
  });

  it('says the board could not load with the artifacts error block and a retry', async () => {
    const { query, http, settle } = await setup('/p/tc/artifacts');
    http.expectOne(designBoardUrlOf('tc')).flush({}, { status: 502, statusText: 'Bad Gateway' });
    await settle();
    expect(textOf(query('[data-testid="canvas-error"] .tc-state-block__title'))).toBe(
      'Не удалось загрузить артефакты',
    );
  });
});
