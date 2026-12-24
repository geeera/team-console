import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { ProjectsStore } from '@console/entities/project';
import {
  RUNNER_FIXTURE_IDS,
  RunnerHelpEntry,
  runnerFixture,
  type RunnerHelp,
  type RunnersStatus,
} from '@console/entities/runner';
import { InstallOffer } from '@console/features/install-app';
import { provideConsoleI18n } from '@console/shared/i18n';
import { Sheet } from '@console/shared/ui';
import type { RunnerDto } from '@shared/contracts';
import { Subject } from 'rxjs';
import { RunnerHelpDialog } from './runner-help-dialog';
import { isHelpQuietRoute, RunnerHelpController, RUNNER_HELP_STALE_MS } from './runner-help';
import { RUNNER_HELP_KEY } from './runner-help-memory';
import { RunnerHelpState } from './runner-help-state';
import { RunnerSetupFlow } from './runner-setup-flow';

@Component({ template: '' })
class Blank {}

const outdatedMac = runnerFixture({ belowMinimum: true, version: '0.1.0' });

describe('isHelpQuietRoute (#1552 UX §2)', () => {
  it('holds the help back on the runner screens and the setup flow only', () => {
    expect(isHelpQuietRoute('/settings/runners')).toBe(true);
    expect(isHelpQuietRoute('/settings/projects/team-console')).toBe(true);
    expect(isHelpQuietRoute('/overview#add-project')).toBe(true);
    expect(isHelpQuietRoute('/overview?x=1#add-project')).toBe(true);
    expect(isHelpQuietRoute('/overview')).toBe(false);
    expect(isHelpQuietRoute('/settings/projects/team-console/team')).toBe(false);
    expect(isHelpQuietRoute('/needs-you')).toBe(false);
    expect(isHelpQuietRoute('/settings')).toBe(false);
  });
});

describe('RunnerHelpController (#1552)', () => {
  interface Setup {
    readonly help?: RunnerHelp | null;
    readonly url?: string;
    readonly sheetOpen?: boolean;
    readonly installShown?: boolean;
  }

  async function setup({
    help = { kind: 'outdated', subject: outdatedMac, others: 0 },
    url = '/needs-you',
    sheetOpen = false,
    installShown = false,
  }: Setup = {}) {
    sessionStorage.clear();
    const helpSignal = signal<RunnerHelp | null>(help);
    const status = signal<RunnersStatus>('ready');
    const readAt = signal<number | null>(Date.now());
    const runners = {
      status,
      readAt,
      runners: signal<readonly RunnerDto[]>([]),
      ready: vi.fn(async () => undefined),
      refresh: vi.fn(async () => true),
    };
    const state = {
      runners,
      help: helpSignal,
      problem: () => {
        const value = helpSignal();
        return value === null || value.kind === 'healthy' ? null : value.kind;
      },
    };
    const closed = new Subject<unknown>();
    const sheet = {
      open: vi.fn(() => ({ closed })),
      hasOpen: vi.fn(() => sheetOpen),
    };
    const flow = {
      connect: vi.fn(async () => undefined),
      check: vi.fn(async () => undefined),
      editProjects: vi.fn(async () => undefined),
    };
    TestBed.configureTestingModule({
      providers: [
        provideConsoleI18n(),
        provideRouter([{ path: '**', component: Blank }]),
        { provide: RunnerHelpState, useValue: state },
        { provide: ProjectsStore, useValue: { ready: vi.fn(async () => undefined) } },
        { provide: InstallOffer, useValue: { isShownHere: () => installShown } },
        { provide: Sheet, useValue: sheet },
        { provide: RunnerSetupFlow, useValue: flow },
      ],
    });
    await TestBed.inject(Router).navigateByUrl(url);
    const controller = TestBed.inject(RunnerHelpController);
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 4; i += 1) {
        await new Promise((resolve) => setTimeout(resolve));
        TestBed.tick();
      }
    };
    await settle();
    return { controller, sheet, flow, state, helpSignal, status, readAt, runners, closed, settle };
  }

  afterEach(() => {
    sessionStorage.clear();
    document.body.innerHTML = '';
  });

  it('opens the outdated dialog by itself once, records it, and fills the entry', async () => {
    const { sheet, closed, settle } = await setup();
    expect(sheet.open).toHaveBeenCalledTimes(1);
    expect(sheet.open).toHaveBeenCalledWith(
      RunnerHelpDialog,
      expect.objectContaining({
        width: 'wide',
        data: expect.objectContaining({ view: expect.objectContaining({ kind: 'outdated' }) }),
      }),
    );
    expect(JSON.parse(sessionStorage.getItem(RUNNER_HELP_KEY) ?? 'null')).toEqual({ shown: ['outdated'] });
    expect(TestBed.inject(RunnerHelpEntry).problem()).toBe('outdated');

    closed.next({ kind: 'later' });
    closed.complete();
    await settle();
    await TestBed.inject(Router).navigateByUrl('/overview');
    await settle();
    expect(sheet.open).toHaveBeenCalledTimes(1);
  });

  it('reopens from the entry after «Позже» and records nothing more', async () => {
    const { sheet, closed, settle } = await setup();
    closed.next({ kind: 'later' });
    closed.complete();
    await settle();
    TestBed.inject(RunnerHelpEntry).open(null);
    await settle();
    expect(sheet.open).toHaveBeenCalledTimes(2);
    expect(JSON.parse(sessionStorage.getItem(RUNNER_HELP_KEY) ?? 'null')).toEqual({ shown: ['outdated'] });
  });

  it('opens a new state by itself once more', async () => {
    const { sheet, closed, helpSignal, settle } = await setup();
    closed.next({ kind: 'later' });
    closed.complete();
    await settle();
    sheet.open.mockReturnValue({ closed: new Subject() });
    helpSignal.set({
      kind: 'offline',
      subject: { ...outdatedMac, belowMinimum: false, online: false },
      others: 0,
    });
    await settle();
    expect(sheet.open).toHaveBeenCalledTimes(2);
    expect(JSON.parse(sessionStorage.getItem(RUNNER_HELP_KEY) ?? 'null')).toEqual({
      shown: ['outdated', 'offline'],
    });
  });

  it.each([
    ['healthy', { help: { kind: 'healthy' } as RunnerHelp }],
    ['a failed read, a member or no pull project', { help: null }],
    ['another dialog', { sheetOpen: true }],
    ['the install card', { installShown: true }],
    ['Settings › Runners', { url: '/settings/runners' }],
    ['the setup checklist', { url: '/settings/projects/team-console' }],
    ['the add-project sheet', { url: '/overview#add-project' }],
  ])('never opens by itself on %s', async (_name, options: Setup) => {
    const { sheet, flow } = await setup(options);
    expect(sheet.open).not.toHaveBeenCalled();
    expect(flow.connect).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(RUNNER_HELP_KEY)).toBeNull();
  });

  it('hides the entry on a failed read or for a member, and shows it on Settings › Runners', async () => {
    const { helpSignal, settle } = await setup({ url: '/settings/runners' });
    const entry = TestBed.inject(RunnerHelpEntry);
    expect(entry.problem()).toBe('outdated');
    helpSignal.set(null);
    await settle();
    expect(entry.problem()).toBeNull();
  });

  it('keeps the entry while a read is under way', async () => {
    const { status, helpSignal, settle } = await setup({ url: '/settings/runners' });
    status.set('loading');
    helpSignal.set(null);
    await settle();
    expect(TestBed.inject(RunnerHelpEntry).problem()).toBe('outdated');
  });

  it('never opens over a draft, and tries again at the next navigation', async () => {
    const input = document.createElement('input');
    input.value = 'draft';
    document.body.appendChild(input);
    const { sheet, settle } = await setup();
    expect(sheet.open).not.toHaveBeenCalled();
    input.remove();
    await TestBed.inject(Router).navigateByUrl('/overview');
    await settle();
    expect(sheet.open).toHaveBeenCalledTimes(1);
  });

  it('hands no runner, sign-in and no projects to their own dialogs with a lead', async () => {
    const signIn = runnerFixture({
      lastCheck: { state: 'failed', reason: 'credential-missing', finishedAt: '2026-12-23T10:00:00.000Z' },
    });
    const noRunner = await setup({ help: { kind: 'no-runner' } });
    expect(noRunner.flow.connect).toHaveBeenCalledWith({ lead: expect.stringContaining('нет раннера') });
    expect(JSON.parse(sessionStorage.getItem(RUNNER_HELP_KEY) ?? 'null')).toEqual({ shown: ['no-runner'] });
    TestBed.resetTestingModule();

    const check = await setup({ help: { kind: 'sign-in', subject: signIn, others: 0 } });
    expect(check.flow.check).toHaveBeenCalledWith(signIn, {
      lead: 'Раннер «Mac» на связи, но последняя проверка не нашла вход в Claude.',
      stored: signIn.lastCheck,
    });
    TestBed.resetTestingModule();

    const picker = await setup({
      help: { kind: 'no-projects', subject: runnerFixture({ servedProjects: [] }), others: 0 },
    });
    expect(picker.flow.editProjects).toHaveBeenCalledWith(
      expect.objectContaining({ id: RUNNER_FIXTURE_IDS.mac }),
      {
        lead: expect.stringContaining('Выберите проекты'),
      },
    );
  });

  it('shows the D3 note for an all-projects runner another owner holds, instead of the picker', async () => {
    const held = runnerFixture({ projectScope: 'all', allowedProjects: [], servedProjects: [] });
    const { sheet, flow } = await setup({ help: { kind: 'no-projects', subject: held, others: 0 } });
    expect(flow.editProjects).not.toHaveBeenCalled();
    expect(sheet.open).toHaveBeenCalledWith(
      RunnerHelpDialog,
      expect.objectContaining({
        data: expect.objectContaining({ view: expect.objectContaining({ kind: 'held' }) }),
      }),
    );
  });

  it('reads again on return to the page only once the last read is a minute old', async () => {
    const { runners, readAt, closed, settle } = await setup();
    closed.next({ kind: 'later' });
    closed.complete();
    await settle();
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(runners.refresh).not.toHaveBeenCalled();
    readAt.set(Date.now() - RUNNER_HELP_STALE_MS);
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(runners.refresh).toHaveBeenCalledTimes(1);
  });

  it('opens Settings › Runners from the dialog and gives focus to the main column', async () => {
    const main = document.createElement('main');
    main.id = 'tc-main';
    main.tabIndex = -1;
    document.body.appendChild(main);
    const { closed, settle } = await setup();
    closed.next({ kind: 'runners' });
    closed.complete();
    await settle();
    expect(TestBed.inject(Router).url).toBe('/settings/runners');
    expect(document.activeElement).toBe(main);
  });
});
