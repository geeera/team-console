import { LiveAnnouncer } from '@angular/cdk/a11y';
import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ProjectsStore } from '@console/entities/project';
import {
  RunnersApi,
  runnerCheckFixture,
  runnerFixture,
  type RunnerCheck,
  type RunnerResult,
} from '@console/entities/runner';
import { NetworkStatus } from '@console/shared/api';
import { provideConsoleI18n } from '@console/shared/i18n';
import { DIALOG_DATA, DialogRef, Sheet } from '@console/shared/ui';
import {
  acceptRepositoryCommandOf,
  OWNER_ACCOUNT_ID,
  type ProjectDto,
  type RunnerDto,
} from '@shared/contracts';
import { of } from 'rxjs';
import { ManageRunner } from './manage-runner';
import { RunnerCheckDialog, type RunnerCheckData } from './runner-check-dialog';

describe('ManageRunner.check (#1062)', () => {
  it('opens the check sheet named after the runner and resolves once it closes', async () => {
    const sheet = { open: vi.fn(() => ({ closed: of(undefined) })) };
    TestBed.configureTestingModule({
      providers: [
        provideConsoleI18n(),
        { provide: Sheet, useValue: sheet },
        { provide: RunnersApi, useValue: {} },
      ],
    });
    await TestBed.inject(ManageRunner).check({ accountId: OWNER_ACCOUNT_ID, runner: runnerFixture() });
    expect(sheet.open).toHaveBeenCalledWith(
      RunnerCheckDialog,
      expect.objectContaining({
        title: 'Раннер «Mac»',
        data: { accountId: OWNER_ACCOUNT_ID, runner: runnerFixture() },
      }),
    );
  });
});

describe('RunnerCheckDialog (#1062)', () => {
  async function render({
    runner = runnerFixture(),
    online = true,
    startCheck = (): RunnerResult<RunnerCheck> => ({ ok: true, value: runnerCheckFixture() }),
    readCheck = (): RunnerResult<RunnerCheck> => ({
      ok: true,
      value: runnerCheckFixture({ state: 'passed', claudeVersion: '2.1.4' }),
    }),
    extra = {},
    projects = [],
  }: {
    runner?: RunnerDto;
    online?: boolean;
    startCheck?: () => RunnerResult<RunnerCheck>;
    readCheck?: () => RunnerResult<RunnerCheck>;
    extra?: Partial<RunnerCheckData>;
    projects?: readonly Pick<ProjectDto, 'slug' | 'repo' | 'displayName'>[];
  } = {}) {
    const close = vi.fn();
    const api = {
      startCheck: vi.fn(async (_account: string, _runner: string) => startCheck()),
      check: vi.fn(async (_account: string, _runner: string, _check: string) => readCheck()),
    };
    TestBed.configureTestingModule({
      providers: [
        provideConsoleI18n(),
        { provide: RunnersApi, useValue: api },
        {
          provide: ProjectsStore,
          useValue: { bySlug: (slug: string) => projects.find((project) => project.slug === slug) },
        },
        { provide: DialogRef, useValue: { close } },
        { provide: NetworkStatus, useValue: { online: signal(online) } },
        {
          provide: DIALOG_DATA,
          useValue: { accountId: OWNER_ACCOUNT_ID, runner, ...extra } satisfies RunnerCheckData,
        },
      ],
    });
    const announce = vi.spyOn(TestBed.inject(LiveAnnouncer), 'announce').mockResolvedValue();
    const fixture = TestBed.createComponent(RunnerCheckDialog);
    document.body.appendChild(fixture.nativeElement);
    const root = fixture.nativeElement as HTMLElement;
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 4; i += 1) {
        await fixture.whenStable();
        await new Promise((resolve) => setTimeout(resolve));
      }
    };
    await settle();
    const find = (id: string): HTMLElement | null => root.querySelector(`[data-testid="${id}"]`);
    return { fixture, root, find, api, close, announce, settle };
  }

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('shows the command that accepts a served project’s repository, for the runner’s own system (#1612)', async () => {
    const { find } = await render({
      runner: runnerFixture({
        servedProjects: ['storify', 'not-listed-here'].map((slug) => ({
          slug,
          accessSource: 'subscription',
          fit: true,
        })),
      }),
      projects: [{ slug: 'storify', repo: 'acme/storify', displayName: 'Storify' }],
    });
    const section = find('runner-check-repositories');
    const codes = [...(section?.querySelectorAll('[data-testid="copy-code-text"]') ?? [])];
    expect(codes.map((code) => code.textContent)).toEqual([
      acceptRepositoryCommandOf('mac', 'storify', 'acme/storify'),
    ]);
  });

  it('shows the command of both systems for a runner whose system is not known (#1612)', async () => {
    const runner = runnerFixture({
      isolation: 'none',
      servedProjects: [{ slug: 'storify', accessSource: 'subscription', fit: true }],
    });
    const { find } = await render({
      runner: { ...runner, host: { ...runner.host, os: 'freebsd' } },
      projects: [{ slug: 'storify', repo: 'acme/storify', displayName: 'Storify' }],
    });
    const codes = [
      ...(find('runner-check-repositories')?.querySelectorAll('[data-testid="copy-code-text"]') ?? []),
    ];
    expect(codes.map((code) => code.textContent)).toEqual([
      acceptRepositoryCommandOf('mac', 'storify', 'acme/storify'),
      acceptRepositoryCommandOf('linux', 'storify', 'acme/storify'),
    ]);
  });

  it('starts the check as it opens, announces the start, and shows the pass for a Mac', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { find, api, announce, settle } = await render();
      expect(api.startCheck).toHaveBeenCalledTimes(1);
      expect(api.startCheck).toHaveBeenCalledWith(OWNER_ACCOUNT_ID, runnerFixture().id);
      expect(announce).toHaveBeenCalledWith('Проверяем раннер.', 'polite');
      expect(find('runner-check')?.getAttribute('data-state')).toBe('queued');
      expect(find('runner-check')?.querySelector('h3')?.textContent?.trim()).toBe('Проверка раннера');

      await vi.advanceTimersByTimeAsync(2_000);
      await settle();
      expect(find('runner-check')?.getAttribute('data-state')).toBe('passed');
      expect(find('runner-check-passed')?.textContent).toContain('вход в Claude найден');
    } finally {
      vi.useRealTimers();
    }
  });

  // #1552 UX §4.5: the runner help opens the panel on the stored check; an automatic open must not act on the machine.
  it('opens on a stored failed check with its lead and starts none until «Проверить снова»', async () => {
    const { find, api } = await render({
      extra: {
        stored: { state: 'failed', reason: 'credential-missing', finishedAt: '2026-12-23T10:00:00.000Z' },
        lead: 'Раннер «Mac» на связи, но последняя проверка не нашла вход в Claude.',
      },
    });
    expect(api.startCheck).not.toHaveBeenCalled();
    expect(find('runner-check-lead')?.textContent).toContain('последняя проверка не нашла вход');
    expect(find('runner-check')?.getAttribute('data-state')).toBe('credential');
    find('runner-check-start')?.click();
    await new Promise((resolve) => setTimeout(resolve));
    expect(api.startCheck).toHaveBeenCalledTimes(1);
  });

  it('reads a stored failure with a code this build does not know as the generic state', async () => {
    const { find, api } = await render({
      extra: {
        stored: { state: 'failed', reason: 'brand-new-code', finishedAt: '2026-12-23T10:00:00.000Z' },
      },
    });
    expect(api.startCheck).not.toHaveBeenCalled();
    expect(find('runner-check')?.getAttribute('data-state')).toBe('unknown');
  });

  it('words the fixes for Linux on a container runner', async () => {
    const { find } = await render({
      runner: runnerFixture({ isolation: 'container' }),
      startCheck: () => ({
        ok: true,
        value: runnerCheckFixture({ state: 'failed', reason: 'credential-missing' }),
      }),
    });
    expect(find('runner-check-title')?.textContent).toContain('Ключ API не найден');
  });

  it('shows C8 without a request for a runner below the minimum version', async () => {
    const { find, api, announce } = await render({ runner: runnerFixture({ belowMinimum: true }) });
    expect(api.startCheck).not.toHaveBeenCalled();
    expect(find('runner-check')?.getAttribute('data-state')).toBe('outdated');
    expect(find('runner-check-start')).toBeNull();
    expect(announce).toHaveBeenCalledWith('Эта версия раннера не умеет проходить проверку', 'polite');
  });

  it('waits in C0 while the browser is offline, with the offline banner', async () => {
    const { find, api } = await render({ online: false });
    expect(api.startCheck).not.toHaveBeenCalled();
    expect(find('runner-check')?.getAttribute('data-state')).toBe('idle');
    expect(find('runner-check-offline')).not.toBeNull();
    const start = find('runner-check-start') as HTMLButtonElement;
    expect(start.getAttribute('aria-disabled')).toBe('true');
    start.click();
    expect(api.startCheck).not.toHaveBeenCalled();
  });

  it('shows a failed start as the danger banner and takes «Проверить» away on a 403', async () => {
    const { find } = await render({
      startCheck: () => ({ ok: false, failure: { kind: 'forbidden', slug: null, field: null } }),
    });
    expect(find('runner-check-error')?.getAttribute('role')).toBe('alert');
    expect(find('runner-check')?.getAttribute('data-state')).toBe('idle');
    expect(find('runner-check-start')).toBeNull();
  });

  it('closes at once in the middle of a check, with no confirm', async () => {
    const { find, close } = await render({ readCheck: () => ({ ok: true, value: runnerCheckFixture() }) });
    expect(find('runner-check')?.getAttribute('aria-busy')).toBe('true');
    (find('runner-check-close') as HTMLButtonElement).click();
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('closing the runner card check sheet mid-check (#1062)', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it.each([
    [
      '«Закрыть»',
      (): void => document.querySelector<HTMLElement>('[data-testid="runner-check-close"]')?.click(),
    ],
    [
      'Escape',
      (): void => {
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }),
        );
      },
    ],
  ])('stops the polling when closed with %s', async (_way, dismiss) => {
    vi.useFakeTimers();
    const api = {
      startCheck: vi.fn(async () => ({ ok: true, value: runnerCheckFixture() })),
      check: vi.fn(async () => ({ ok: true, value: runnerCheckFixture() })),
    };
    TestBed.configureTestingModule({
      providers: [
        provideConsoleI18n(),
        { provide: RunnersApi, useValue: api },
        { provide: NetworkStatus, useValue: { online: signal(true) } },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    vi.spyOn(TestBed.inject(LiveAnnouncer), 'announce').mockResolvedValue();
    const closed = vi.fn();
    void TestBed.inject(ManageRunner)
      .check({ accountId: OWNER_ACCOUNT_ID, runner: runnerFixture() })
      .then(closed);
    const settle = async (ms: number): Promise<void> => {
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(ms);
      TestBed.tick();
    };
    await settle(0);
    await settle(2_000);
    await settle(2_000);
    expect(api.check).toHaveBeenCalledTimes(2);

    dismiss();
    await settle(0);
    expect(closed).toHaveBeenCalled();

    // Neither the timer nor the wake-ups of the shared poll may read for a closed sheet.
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('online'));
    await settle(60_000);
    expect(api.check).toHaveBeenCalledTimes(2);
  });
});
