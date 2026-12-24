import { HttpErrorResponse } from '@angular/common/http';
import { ApplicationInitStatus, ErrorHandler } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  OverviewApi,
  UnexpectedOverviewResponse,
  type Overview,
  type OverviewProject,
} from '@console/entities/project';
import { provideConsoleI18n } from '@console/shared/i18n';
import { CaughtUpTeams } from './caught-up-teams';

const READ_PROJECT: OverviewProject = {
  kind: 'read',
  slug: 'team-console',
  name: 'Team Console',
  team: 'running',
  sprint: { number: 3, title: 'Sprint 03', dueOn: '2026-10-16', planned: 8, shipped: 3 },
  needsYou: [],
  setup: false,
  setupUrl: null,
  snooze: { snoozed: false },
  goal: null,
};

describe('CaughtUpTeams (#1423 C1)', () => {
  async function render(load: () => Promise<Overview>) {
    const handleError = vi.fn();
    await TestBed.configureTestingModule({
      imports: [CaughtUpTeams],
      providers: [
        provideConsoleI18n(),
        provideRouter([]),
        { provide: OverviewApi, useValue: { load } },
        { provide: ErrorHandler, useValue: { handleError } },
      ],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(CaughtUpTeams);
    fixture.autoDetectChanges();
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await fixture.whenStable();
    return { root: fixture.nativeElement as HTMLElement, handleError };
  }

  it('lists each read project under its own heading, its sprint, demo day and team, opening the board', async () => {
    const { root } = await render(async () => ({
      projects: [
        READ_PROJECT,
        { kind: 'failed', slug: 'broken', name: 'Broken', problem: 'github-app-not-installed' },
      ],
      merged: null,
    }));
    const teams = root.querySelector('[data-testid="caught-up-teams"]') as HTMLElement;
    expect(teams.getAttribute('aria-labelledby')).toBe('caught-up-teams');
    expect(root.querySelector('h3#caught-up-teams')?.textContent?.trim()).toBe('Что делают команды');
    const rows = teams.querySelectorAll('tc-list-row');
    // A project that could not be read is left to the attention rows, which say why.
    expect(rows).toHaveLength(1);
    expect(rows[0]?.querySelector('a')?.getAttribute('href')).toBe('/p/team-console/board');
    expect(rows[0]?.textContent).toContain('Team Console');
    expect(rows[0]?.querySelector('[data-testid="caught-up-sprint"]')?.textContent).toContain(
      'Sprint 03 · демо 16 октября',
    );
    expect(rows[0]?.querySelector('[data-testid="caught-up-team"]')?.textContent?.trim()).toBe('В работе');
  });

  it('says «no sprint» for a project without one, and draws nothing with no project read', async () => {
    const one = await render(async () => ({ projects: [{ ...READ_PROJECT, sprint: null }], merged: null }));
    expect(one.root.querySelector('[data-testid="caught-up-sprint"]')?.textContent?.trim()).toBe(
      'Нет текущего спринта',
    );
    TestBed.resetTestingModule();
    const none = await render(async () => ({ projects: [], merged: null }));
    expect(none.root.querySelector('h3')).toBeNull();
    expect(none.root.querySelector('[data-testid="caught-up-teams"]')).toBeNull();
  });

  it('says so in one quiet line when the read is refused or malformed, reporting neither', async () => {
    const refused = await render(async () => {
      throw new HttpErrorResponse({ status: 503 });
    });
    expect(refused.root.querySelector('[data-testid="caught-up-teams-failed"]')?.textContent).toContain(
      'Не удалось прочитать, чем заняты команды.',
    );
    expect(refused.handleError).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    const malformed = await render(async () => {
      throw new UnexpectedOverviewResponse();
    });
    expect(malformed.root.querySelector('[data-testid="caught-up-teams-failed"]')).not.toBeNull();
    expect(malformed.handleError).not.toHaveBeenCalled();
  });

  it('reports any other failure as the bug it is, and still shows the quiet line', async () => {
    const bug = new TypeError('boom');
    const { root, handleError } = await render(async () => {
      throw bug;
    });
    expect(handleError).toHaveBeenCalledWith(bug);
    expect(root.querySelector('[data-testid="caught-up-teams-failed"]')).not.toBeNull();
  });
});
