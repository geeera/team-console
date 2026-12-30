import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { NeedsYouCounts, ProjectsStore } from '@console/entities/project';
import { provideConsoleI18n } from '@console/shared/i18n';
import { DIALOG_DATA, DialogRef } from '@console/shared/ui';
import type { ShellStop } from './app-shell';
import { ProjectsSheet, type ProjectsSheetData, type SheetNotices } from './projects-sheet';

const STOP: ShellStop = { entry: 'stop', when: '' };

describe('ProjectsSheet: answers that arrive while it is open (#1693)', () => {
  const status = signal<'loading' | 'error'>('loading');
  const notices = signal<SheetNotices | null>(null);
  const showsLimits = signal(false);
  const stop = signal<ShellStop | null>(null);

  beforeEach(() => {
    status.set('loading');
    notices.set(null);
    showsLimits.set(false);
    stop.set(null);
  });

  async function open(kept: Pick<ProjectsSheetData, 'keepsOwnerPlaces' | 'keepsStopPlace'>) {
    const data: ProjectsSheetData = {
      ...kept,
      notices,
      showsLimits,
      stop,
      area: signal('overview'),
      openStop: vi.fn(),
    };
    TestBed.configureTestingModule({
      providers: [
        provideConsoleI18n(),
        provideRouter([]),
        { provide: DIALOG_DATA, useValue: data },
        { provide: DialogRef, useValue: { close: vi.fn() } },
        { provide: ProjectsStore, useValue: { status, hasProjects: signal(false) } },
        { provide: NeedsYouCounts, useValue: { total: signal(0) } },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(ProjectsSheet);
    const root = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
    /** The rows and kept places from top to bottom, the projects among them. */
    const layout = () =>
      [...root.querySelectorAll('[data-testid], .sheet__place, .sheet__stop--place, .sheet__projects')].map(
        (element) =>
          element.getAttribute('data-testid') ?? element.classList.item(element.classList.length - 1),
      );
    return { settle: () => fixture.whenStable(), layout };
  }

  function ownerAnswers(): void {
    notices.set({ count: 1, text: '1' });
    showsLimits.set(true);
  }

  it('the owner’s rows and the stop row take the places kept for them', async () => {
    const { layout, settle } = await open({ keepsOwnerPlaces: true, keepsStopPlace: true });
    const kept = layout();
    expect(kept).toEqual([
      'sheet-needs-you',
      'sheet__place',
      'sheet-decisions',
      'sheet-overview',
      'sheet-analytics',
      'sheet__place',
      'sheet__stop--place',
      'sheet__projects',
    ]);
    ownerAnswers();
    stop.set(STOP);
    await settle();
    expect(layout()).toHaveLength(kept.length);
    expect(layout()).toEqual([
      'sheet-needs-you',
      'sheet-notices',
      'sheet-decisions',
      'sheet-overview',
      'sheet-analytics',
      'sheet-limits',
      'sheet-stop',
      'sheet__projects',
    ]);
  });

  it('owner’s rows without a place wait for the next opening', async () => {
    const { layout, settle } = await open({ keepsOwnerPlaces: false, keepsStopPlace: false });
    const before = layout();
    ownerAnswers();
    await settle();
    expect(layout()).toEqual(before);
  });

  it('rows that were there at the opening keep their place when they go', async () => {
    ownerAnswers();
    stop.set(STOP);
    const { layout, settle } = await open({ keepsOwnerPlaces: false, keepsStopPlace: false });
    notices.set(null);
    showsLimits.set(false);
    stop.set(null);
    await settle();
    expect(layout().filter((row) => row?.includes('place'))).toHaveLength(3);
  });

  it('a stop row the device never saw stands above the projects while they still load', async () => {
    const { layout, settle } = await open({ keepsOwnerPlaces: true, keepsStopPlace: false });
    expect(layout().at(-1)).toBe('sheet__projects');
    stop.set(STOP);
    await settle();
    status.set('error');
    await settle();
    expect(layout().slice(-2)).toEqual(['sheet-stop', 'sheet__projects']);
  });

  it('it stands under the projects when they were there first', async () => {
    status.set('error');
    const { layout, settle } = await open({ keepsOwnerPlaces: true, keepsStopPlace: false });
    stop.set(STOP);
    await settle();
    expect(layout().slice(-2)).toEqual(['sheet__projects', 'sheet-stop']);
  });
});
