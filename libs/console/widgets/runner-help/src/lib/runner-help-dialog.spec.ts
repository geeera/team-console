import { LiveAnnouncer } from '@angular/cdk/a11y';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  MAC_APPLY_COMMAND,
  MAC_KICKSTART_COMMAND,
  MAC_PLAN_COMMAND,
  runnerFixture,
  type RunnerHelp,
} from '@console/entities/runner';
import { provideConsoleI18n } from '@console/shared/i18n';
import { DIALOG_DATA, DialogRef } from '@console/shared/ui';
import type { RunnerDto, RunnerReleaseDto } from '@shared/contracts';
import {
  HELP_POLL_LIMIT_MS,
  HELP_POLL_MS,
  RunnerHelpDialog,
  type RunnerHelpDialogData,
} from './runner-help-dialog';
import { RUNNER_HELP_KEY } from './runner-help-memory';
import { RunnerHelpState } from './runner-help-state';
import { helpViewOf } from './runner-help-view';

const outdatedMac = runnerFixture({ belowMinimum: true, version: '0.1.0', name: 'Mac' });

describe('RunnerHelpDialog (#1552)', () => {
  async function render({
    help = { kind: 'outdated', subject: outdatedMac, others: 0 } as RunnerHelp,
    release = { version: '0.2.0', minimumVersion: '0.2.0' } as RunnerReleaseDto,
    refresh = async (): Promise<boolean> => true,
  } = {}) {
    sessionStorage.clear();
    const helpSignal = signal<RunnerHelp | null>(help);
    const runners = signal<readonly RunnerDto[]>('subject' in help ? [help.subject] : []);
    const state = {
      runners: { release: signal(release), runners, refresh: vi.fn(refresh) },
      help: helpSignal,
    };
    const view = helpViewOf(help, true);
    if (view === null) {
      throw new Error('no view for this help');
    }
    const title = signal('');
    const close = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        provideConsoleI18n(),
        { provide: RunnerHelpState, useValue: state },
        { provide: DialogRef, useValue: { close } },
        { provide: DIALOG_DATA, useValue: { view, title } satisfies RunnerHelpDialogData },
      ],
    });
    const announce = vi.spyOn(TestBed.inject(LiveAnnouncer), 'announce').mockResolvedValue();
    const fixture = TestBed.createComponent(RunnerHelpDialog);
    document.body.appendChild(fixture.nativeElement);
    const root = fixture.nativeElement as HTMLElement;
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 3; i += 1) {
        await fixture.whenStable();
        await new Promise((resolve) => setTimeout(resolve));
      }
    };
    await settle();
    const find = (id: string): HTMLElement | null => root.querySelector(`[data-testid="${id}"]`);
    return { fixture, root, find, title, close, announce, settle, helpSignal, runners, state };
  }

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
    sessionStorage.clear();
  });

  it('shows the Mac update for 0.1.0: four steps, the service move in three blocks, and its title', async () => {
    const { root, find, title } = await render();
    expect(title()).toBe('Обновите раннер «Mac»');
    expect(find('runner-help-body')?.textContent).toContain('версия 0.1.0');
    expect(find('runner-help-arch')?.textContent).toContain('arm64');
    const steps = Array.from(root.querySelectorAll('[data-step]')).map((step) =>
      step.getAttribute('data-step'),
    );
    expect(steps).toEqual(['download', 'unpack', 'moveService', 'check']);
    expect(root.querySelector('[data-step="download"] h3')?.textContent).toContain('0.2.0');
    expect(find('runner-help-command-plan')?.textContent).toContain(MAC_PLAN_COMMAND);
    expect(root.textContent).toContain(MAC_APPLY_COMMAND);
    expect(root.textContent).toContain('Bootstrap failed: 5');
    expect(find('runner-help-waiting')?.textContent).toContain('0.2.0');
    expect(find('runner-help-later')).not.toBeNull();
    // The help never asks for a Claude token (the attestation's issuer host is the only "token" on screen).
    expect(root.textContent?.replaceAll('token.actions.githubusercontent.com', '')).not.toMatch(
      /token|токен/i,
    );
  });

  it('restarts the service with kickstart for a runner that ships its own node', async () => {
    const { root } = await render({
      help: { kind: 'outdated', subject: runnerFixture({ belowMinimum: true, version: '0.2.0' }), others: 0 },
      release: { version: '0.3.0', minimumVersion: '0.3.0' },
    });
    expect(
      Array.from(root.querySelectorAll('[data-step]')).map((step) => step.getAttribute('data-step')),
    ).toEqual(['download', 'unpack', 'restartService', 'check']);
    expect(root.textContent).toContain(MAC_KICKSTART_COMMAND);
  });

  it('asks for the processor when the runner reported none a release exists for', async () => {
    const { find, root } = await render({
      help: {
        kind: 'outdated',
        subject: { ...outdatedMac, host: { ...outdatedMac.host, arch: 'ppc' } },
        others: 0,
      },
    });
    expect(find('runner-help-arch')).toBeNull();
    expect(find('runner-help-arch-pick')).not.toBeNull();
    expect(root.textContent).toContain('darwin-arm64');
    find('runner-help-arch-x64')?.click();
    await new Promise((resolve) => setTimeout(resolve));
    expect(root.textContent).toContain('darwin-x64');
  });

  it('gives only the runbook when the release is unknown, and two runbooks on Linux', async () => {
    const unknown = await render({ release: { version: null, minimumVersion: '0.2.0' } });
    expect(unknown.find('runner-help-runbook')?.getAttribute('href')).toContain('#update-decision-10-rr13');
    expect(unknown.find('runner-help-steps')).toBeNull();
    TestBed.resetTestingModule();
    document.body.innerHTML = '';

    const linux = await render({
      help: {
        kind: 'outdated',
        subject: runnerFixture({
          isolation: 'container',
          host: { os: 'linux', arch: 'x64', hostname: 'vps' },
          belowMinimum: true,
          version: '0.1.0',
        }),
        others: 0,
      },
    });
    expect(linux.find('runner-help-runbooks')?.querySelectorAll('a')).toHaveLength(2);
    expect(linux.find('runner-help-steps')).toBeNull();
    expect(linux.find('runner-help-waiting')).not.toBeNull();
  });

  it('shows offline since when, the reasons and the Mac steps, without self-check before 0.2.0', async () => {
    const seen = new Date(Date.now() - 5 * 60_000).toISOString();
    const { find, root, title } = await render({
      help: {
        kind: 'offline',
        subject: runnerFixture({ online: false, version: '0.1.0', lastSeenAt: seen }),
        others: 2,
      },
    });
    expect(title()).toBe('Раннер «Mac» не на связи');
    expect(find('runner-help-body')?.textContent).toContain('5 минут назад');
    expect(
      Array.from(root.querySelectorAll('[data-step]')).map((step) => step.getAttribute('data-step')),
    ).toEqual(['status', 'log', 'restartService']);
    expect(find('runner-help-others')?.textContent).toContain('Ещё 2 раннера');
  });

  it('words a runner that never reported in', async () => {
    const { find, title } = await render({
      help: { kind: 'offline', subject: runnerFixture({ online: false, lastSeenAt: null }), others: 0 },
    });
    expect(title()).toBe('Раннер «Mac» ещё не выходил на связь');
    expect(find('runner-help-body')?.textContent).toContain('ни разу не выходил');
  });

  it('turns into «готов» when the runner is fixed while open, says so once, and never closes by itself', async () => {
    const { find, title, helpSignal, runners, announce, close, settle } = await render();
    const updated = { ...outdatedMac, belowMinimum: false, version: '0.2.0' };
    runners.set([updated]);
    helpSignal.set({ kind: 'healthy' });
    await settle();
    expect(title()).toBe('Раннер «Mac» готов');
    // 0.2.0 may be inferred from the smoke check: never stated as the exact version.
    expect(find('runner-help-fixed')?.textContent).toContain('с версией 0.2.0 или новее');
    expect(find('runner-help-later')).toBeNull();
    expect(announce).toHaveBeenCalledWith('Раннер Mac готов к заданиям.', 'polite');
    expect(close).not.toHaveBeenCalled();
    find('runner-help-done')?.click();
    expect(close).toHaveBeenCalledWith({ kind: 'done' });
  });

  it('states a version past the inferred one as it is', async () => {
    const { find, helpSignal, runners, settle } = await render({
      release: { version: '0.3.0', minimumVersion: '0.3.0' },
    });
    runners.set([{ ...outdatedMac, belowMinimum: false, version: '0.3.0' }]);
    helpSignal.set({ kind: 'healthy' });
    await settle();
    const text = find('runner-help-fixed')?.textContent ?? '';
    expect(text).toContain('с версией 0.3.0');
    expect(text).not.toContain('или новее');
  });

  it('gives every copy button and code region of a step a name of its own', async () => {
    const outdated = await render();
    const namesIn = (root: HTMLElement): { buttons: string[]; regions: string[] } => ({
      buttons: Array.from(root.querySelectorAll('tc-copy-code button')).map(
        (button) => button.getAttribute('aria-label') ?? '',
      ),
      regions: Array.from(root.querySelectorAll('tc-copy-code [role="region"]')).map(
        (region) => region.getAttribute('aria-label') ?? '',
      ),
    });
    const mac = namesIn(outdated.root);
    expect(mac.buttons).toHaveLength(6);
    expect(new Set(mac.buttons).size).toBe(mac.buttons.length);
    expect(new Set(mac.regions).size).toBe(mac.regions.length);
    expect(mac.regions).toHaveLength(mac.buttons.length);
    expect(mac.buttons).toContain(
      'Копировать команду шага «3. Переведите службу на новую версию»: Сначала план — эта команда ничего не меняет',
    );
    TestBed.resetTestingModule();
    document.body.innerHTML = '';

    const offline = await render({
      help: { kind: 'offline', subject: runnerFixture({ online: false, version: '0.2.0' }), others: 0 },
    });
    const names = namesIn(offline.root);
    expect(names.buttons).toHaveLength(5);
    expect(new Set(names.buttons).size).toBe(names.buttons.length);
    expect(new Set(names.regions).size).toBe(names.regions.length);
    expect(names.buttons).toContain(
      'Копировать команду шага «3. Перезапустите службу»: Если служба загружена',
    );
  });

  it('swaps to another problem in place, records it and announces it; one with its own dialog gets «Открыть»', async () => {
    const { find, title, helpSignal, announce, close, settle } = await render({
      help: { kind: 'offline', subject: runnerFixture({ online: false }), others: 0 },
    });
    helpSignal.set({ kind: 'outdated', subject: outdatedMac, others: 0 });
    await settle();
    expect(title()).toBe('Обновите раннер «Mac»');
    expect(announce).toHaveBeenCalledWith('Теперь другое: Обновите раннер.', 'polite');
    expect(JSON.parse(sessionStorage.getItem(RUNNER_HELP_KEY) ?? 'null')).toEqual({ shown: ['outdated'] });

    helpSignal.set({ kind: 'sign-in', subject: runnerFixture(), others: 0 });
    await settle();
    expect(title()).toBe('Теперь другое: Раннеру нужен вход в Claude');
    find('runner-help-open-changed')?.click();
    expect(close).toHaveBeenCalledWith({ kind: 'open', problem: 'sign-in' });
  });

  it('reads every 10 s while open, shows the banner after failed reads, and goes silent after 10 minutes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let answer = false;
    const { find, state, settle } = await render({ refresh: async () => answer });
    await vi.advanceTimersByTimeAsync(HELP_POLL_MS * 2 + 100);
    await settle();
    expect(state.runners.refresh).toHaveBeenCalledTimes(2);
    expect(find('runner-help-poll-failing')).not.toBeNull();
    answer = true;
    await vi.advanceTimersByTimeAsync(HELP_POLL_MS);
    await settle();
    expect(find('runner-help-poll-failing')).toBeNull();

    await vi.advanceTimersByTimeAsync(HELP_POLL_LIMIT_MS);
    await settle();
    expect(find('runner-help-silent')).not.toBeNull();
    expect(find('runner-help-waiting')).toBeNull();
    find('runner-help-recheck')?.click();
    await settle();
    expect(find('runner-help-still-offline')).not.toBeNull();
  });

  it('closes as «Позже» and opens the runner list from its primary', async () => {
    const { find, close } = await render();
    find('runner-help-later')?.click();
    expect(close).toHaveBeenCalledWith({ kind: 'later' });
    find('runner-help-open-runners')?.click();
    expect(close).toHaveBeenCalledWith({ kind: 'runners' });
  });

  it('shows the D3 note for a runner another owner holds', async () => {
    const { find } = await render({
      help: {
        kind: 'no-projects',
        subject: runnerFixture({ projectScope: 'all', servedProjects: [] }),
        others: 0,
      },
    });
    expect(find('runner-help-body')?.textContent).toContain('не берёт проекты других владельцев');
    expect(find('runner-help-open-runners')).not.toBeNull();
  });
});
