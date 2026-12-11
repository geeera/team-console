import { BreakpointObserver } from '@angular/cdk/layout';
import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  teamGraphFixture,
  TeamGraphApi,
  type TeamGraphResult,
  type TeamGraphRunState,
} from '@console/entities/team-graph';
import { TeamConfigClient, type TeamConfigSaveResult } from '@console/entities/team-config';
import { provideConsoleI18n } from '@console/shared/i18n';
import { Sheet } from '@console/shared/ui';
import { resolveTeamConfig, type TeamConfig, type TeamConfigDto } from '@shared/contracts';
import { of } from 'rxjs';
import { STAMP_MS, TeamGraph } from './team-graph';

const RUNNING: TeamGraphRunState = { phase: 'running', step: 3, maxSteps: 20, waitsForOwner: false };

@Component({
  imports: [TeamGraph],
  template: `<tc-team-graph slug="team-console" [run]="run()" [canManage]="canManage()" />`,
})
class Host {
  readonly run = signal<TeamGraphRunState | null>(RUNNING);
  readonly canManage = signal(true);
}

function configView(canManage = true, config: TeamConfig | null = null, revision = 3): TeamConfigDto {
  const resolved = resolveTeamConfig(config ?? { schema: 'team-config/v1' }, {
    revision,
    accessSource: 'subscription',
  });
  return {
    config,
    revision,
    preset: 'recommended',
    budget: { monthly_usd: null },
    resolved,
    updatedAt: null,
    updatedBy: null,
    updatedByName: null,
    reason: null,
    canManage,
    subscriptionBlocked: false,
  };
}

interface Setup {
  readonly reads?: TeamGraphResult[];
  readonly isPhone?: boolean;
  readonly canManage?: boolean;
  readonly run?: TeamGraphRunState | null;
  /** The Worker's owner signal on the team-config read; the quick edit follows it. */
  readonly configCanManage?: boolean;
  readonly config?: TeamConfig;
}

async function render(options: Setup = {}) {
  const reads = [...(options.reads ?? [{ ok: true, value: teamGraphFixture() }])];
  const last = reads.at(-1);
  const api = { get: vi.fn(async () => reads.shift() ?? last) };
  const sheet = { open: vi.fn(() => ({ closed: of(undefined), close: vi.fn() })) };
  const config = {
    load: vi.fn(async () => ({
      ok: true,
      view: configView(options.configCanManage ?? true, options.config ?? null),
    })),
    save: vi.fn(async (): Promise<TeamConfigSaveResult> => ({ kind: 'failed' })),
  };
  TestBed.configureTestingModule({
    imports: [Host],
    providers: [
      provideConsoleI18n(),
      provideRouter([]),
      { provide: TeamGraphApi, useValue: api },
      { provide: TeamConfigClient, useValue: config },
      { provide: Sheet, useValue: sheet },
      {
        provide: BreakpointObserver,
        useValue: {
          observe: () => of({ matches: options.isPhone ?? false }),
          isMatched: () => options.isPhone ?? false,
        },
      },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(Host);
  fixture.componentInstance.canManage.set(options.canManage ?? true);
  if (options.run !== undefined) {
    fixture.componentInstance.run.set(options.run);
  }
  const root = fixture.nativeElement as HTMLElement;
  document.body.appendChild(root);
  const settle = async (): Promise<void> => {
    for (let index = 0; index < 5; index += 1) {
      await vi.advanceTimersByTimeAsync(0);
    }
    fixture.detectChanges();
    await fixture.whenStable();
  };
  fixture.detectChanges();
  await settle();
  const button = (id: string): HTMLButtonElement | null =>
    root.querySelector<HTMLButtonElement>(`[data-select="${id}"]`);
  const has = (testId: string): boolean => root.querySelector(`[data-testid="${testId}"]`) !== null;
  const key = async (target: Element, keyName: string): Promise<void> => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true }));
    await settle();
  };
  return { fixture, root, api, sheet, config, button, has, key, settle };
}

describe('TeamGraph (#1155)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('draws the stages as buttons in flow order inside one named group, with one tab stop', async () => {
    const view = await render();
    const group = view.root.querySelector('[role="group"]');
    expect(group?.getAttribute('aria-label')).toBe('Схема команды');
    expect(group?.getAttribute('aria-describedby')).toBe('tc-team-graph-hint');
    const nodes = [...view.root.querySelectorAll<HTMLButtonElement>('.tg-node')];
    expect(nodes.map((node) => node.dataset['select'])).toEqual([
      'you',
      'pm',
      'queue',
      'orchestrator',
      'developers',
      'qa',
      'review',
      'security',
      'merge',
    ]);
    expect(nodes.filter((node) => node.tabIndex === 0).map((node) => node.dataset['select'])).toEqual([
      'you',
    ]);
    expect(view.button('developers')?.getAttribute('aria-label')).toMatch(
      /^Разработчики: свободны\. обычные \S+.*, простые .+, сложные .+\. загрузка 0 из \d+\. /,
    );
    expect(view.button('developers')?.getAttribute('aria-label')).toContain(
      'Дальше: QA, Ревью, Безопасность.',
    );
    expect(view.root.querySelector('tc-team-graph-edges')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('moves through the stages with the arrows, Home and End, and keeps one tab stop', async () => {
    const view = await render();
    view.button('you')?.focus();
    await view.key(view.button('you') as Element, 'ArrowRight');
    expect(document.activeElement).toBe(view.button('pm'));
    await view.key(view.button('pm') as Element, 'ArrowDown');
    expect(document.activeElement).toBe(view.button('queue'));
    await view.key(view.button('queue') as Element, 'End');
    expect(document.activeElement).toBe(view.button('merge'));
    expect(view.button('merge')?.tabIndex).toBe(0);
    expect(view.button('you')?.tabIndex).toBe(-1);
    await view.key(view.button('merge') as Element, 'Home');
    expect(document.activeElement).toBe(view.button('you'));
    await view.key(view.button('you') as Element, 'ArrowLeft');
    expect(document.activeElement).toBe(view.button('you'));
  });

  it('opens a stage’s details beside the graph, and Escape returns focus to the stage', async () => {
    const view = await render();
    view.button('developers')?.click();
    await view.settle();
    expect(view.button('developers')?.getAttribute('aria-expanded')).toBe('true');
    const panel = view.root.querySelector('aside[role="dialog"]');
    expect(panel?.textContent).toContain('Разработчики');
    expect(panel?.textContent).toContain('Сейчас ничего не делает.');
    const configure = view.root.querySelector<HTMLAnchorElement>('[data-testid="team-graph-configure"]');
    expect(configure?.getAttribute('href')).toBe('/settings/projects/team-console/team#role-dev');
    await view.key(panel as Element, 'Escape');
    expect(view.root.querySelector('aside[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(view.button('developers'));
    expect(view.button('developers')?.getAttribute('aria-expanded')).toBe('false');
  });

  it.each([
    ['ready', 'в очереди'],
    ['offline', 'ждёт раннера'],
    ['limited', 'ждёт сброса лимита'],
  ] as const)(
    'words a queued task by the runners’ availability: %s (G6, #1326)',
    async (availability, words) => {
      const graph = teamGraphFixture({
        runnerAvailability: availability,
        roles: { dev: { running: 0, queued: 1, items: [412] } },
      });
      const view = await render({ reads: [{ ok: true, value: graph }] });
      view.button('developers')?.click();
      await view.settle();
      const jobs = view.root.querySelector('[data-testid="team-graph-details-jobs"]');
      expect(jobs?.textContent).toContain(`#412 · ${words}`);
    },
  );

  it('leads the checks and the merge to the gates’ rules', async () => {
    const view = await render();
    view.button('merge')?.click();
    await view.settle();
    expect(view.root.querySelector('[data-testid="team-graph-configure"]')?.getAttribute('href')).toBe(
      '/settings/projects/team-console/team#gates',
    );
  });

  it('shows a member the same graph and details, without «Настроить»', async () => {
    const view = await render({ canManage: false, configCanManage: false });
    view.button('developers')?.click();
    await view.settle();
    expect(view.root.querySelector('aside[role="dialog"]')).not.toBeNull();
    expect(view.has('team-graph-configure')).toBe(false);
    expect(view.has('quick-switch')).toBe(false);
    expect(view.has('quick-model')).toBe(false);
    expect(view.has('quick-status')).toBe(false);
  });

  describe('quick edit (#1156, variant Б)', () => {
    const switchOf = (root: HTMLElement, role: string): HTMLButtonElement | null =>
      root.querySelector<HTMLButtonElement>(`[data-role="${role}"] [data-testid="quick-switch"]`);

    it('gives the owner a switch for the tiers that may be off, a lock with its reason for the developer', async () => {
      const view = await render();
      view.button('developers')?.click();
      await view.settle();
      const panel = view.root.querySelector('aside[role="dialog"]') as HTMLElement;
      expect(switchOf(panel, 'dev')).toBeNull();
      expect(panel.querySelector('[data-role="dev"] [data-testid="quick-locked"]')).not.toBeNull();
      expect(panel.querySelector('[data-role="dev"]')?.textContent).toContain(
        'Всегда включена: без неё команда не работает.',
      );
      expect(switchOf(panel, 'dev-light')?.getAttribute('aria-checked')).toBe('true');
      expect(switchOf(panel, 'dev-heavy')).not.toBeNull();
      const models = [
        ...panel.querySelectorAll<HTMLInputElement>('[data-role="dev"] [data-testid="quick-model"] input'),
      ];
      expect(models.map((input) => input.dataset['model'])).toEqual([
        'claude-fable-5-1',
        'claude-opus-5-5',
        'claude-sonnet-5',
      ]);
      expect(panel.textContent).toContain('Сохраняется сразу новой ревизией настроек.');
    });

    it('gives security no switch at all, only its reason', async () => {
      const view = await render();
      view.button('security')?.click();
      await view.settle();
      const panel = view.root.querySelector('aside[role="dialog"]') as HTMLElement;
      expect(panel.querySelector('[data-testid="quick-switch"]')).toBeNull();
      expect(panel.textContent).toContain('Включается сама, когда PR затрагивает безопасность.');
      const models = [...panel.querySelectorAll<HTMLInputElement>('[data-testid="quick-model"] input')];
      expect(models.map((input) => input.dataset['model'])).not.toContain('claude-fable-5-1');
    });

    it('saves over the held revision, changes the node only from the answer, and offers Undo', async () => {
      const view = await render();
      view.button('developers')?.click();
      await view.settle();
      const offConfig: TeamConfig = { schema: 'team-config/v1', roles: { 'dev-heavy': { enabled: false } } };
      let answer!: (result: TeamConfigSaveResult) => void;
      view.config.save.mockReturnValueOnce(new Promise((done) => (answer = done)));

      switchOf(view.root, 'dev-heavy')?.click();
      await view.settle();

      expect(view.config.save).toHaveBeenCalledWith(
        'team-console',
        3,
        expect.objectContaining({ roles: { 'dev-heavy': { enabled: false } } }),
        'Быстрая правка на схеме команды',
      );
      expect(view.root.querySelector('[data-testid="quick-status"]')?.textContent).toContain('Сохраняем…');
      expect(view.root.querySelector('[data-node="developers"]')?.textContent).not.toContain('выключена');

      answer({ kind: 'saved', view: configView(true, offConfig, 4) });
      await view.settle();

      expect(view.root.querySelector('[data-node="developers"]')?.textContent).toContain('выключена');
      expect(view.root.querySelector('[data-testid="quick-status"]')?.textContent).toContain(
        'Сохранено · ревизия 4',
      );
      view.config.save.mockResolvedValueOnce({ kind: 'saved', view: configView(true, null, 5) });
      view.root.querySelector<HTMLButtonElement>('[data-testid="quick-undo"]')?.click();
      await view.settle();

      expect(view.config.save).toHaveBeenLastCalledWith(
        'team-console',
        4,
        expect.not.objectContaining({ roles: expect.anything() }),
        'Отмена быстрой правки на схеме команды',
      );
      expect(view.root.querySelector('[data-node="developers"]')?.textContent).not.toContain('выключена');
      expect(view.root.querySelector('[data-testid="quick-status"]')?.textContent).toContain(
        'Отменено · ревизия 5',
      );
      expect(view.has('quick-undo')).toBe(false);
    });

    it('puts the switch back when the save does not land, and offers Retry', async () => {
      const view = await render();
      view.button('developers')?.click();
      await view.settle();

      switchOf(view.root, 'dev-heavy')?.click();
      await view.settle();

      expect(switchOf(view.root, 'dev-heavy')?.getAttribute('aria-checked')).toBe('true');
      expect(view.root.querySelector('[data-node="developers"]')?.textContent).not.toContain('выключена');
      expect(view.root.querySelector('[data-testid="quick-status"]')?.textContent).toContain(
        'Не удалось сохранить',
      );
      expect(view.has('quick-retry')).toBe(true);
    });

    it('on a 412 says it was changed elsewhere and shows the revision that won', async () => {
      const view = await render();
      view.button('developers')?.click();
      await view.settle();
      const theirs: TeamConfig = { schema: 'team-config/v1', roles: { 'dev-light': { enabled: false } } };
      view.config.save.mockResolvedValueOnce({ kind: 'stale' });
      view.config.load.mockResolvedValueOnce({ ok: true, view: configView(true, theirs, 6) });

      switchOf(view.root, 'dev-heavy')?.click();
      await view.settle();

      expect(view.config.save).toHaveBeenCalledTimes(1);
      expect(view.root.querySelector('[data-testid="quick-status"]')?.textContent).toContain(
        'изменили в другом месте',
      );
      expect(switchOf(view.root, 'dev-heavy')?.getAttribute('aria-checked')).toBe('true');
      expect(switchOf(view.root, 'dev-light')?.getAttribute('aria-checked')).toBe('false');
    });

    it('on a 403 turns the details read-only', async () => {
      const view = await render();
      view.button('developers')?.click();
      await view.settle();
      view.config.save.mockResolvedValueOnce({ kind: 'forbidden' });

      switchOf(view.root, 'dev-heavy')?.click();
      await view.settle();

      expect(view.has('quick-switch')).toBe(false);
      expect(view.root.querySelector('[data-testid="quick-status"]')?.textContent).toContain(
        'Вы больше не владелец проекта.',
      );
    });

    it('says a 422 under the role it names, and in the status line for any other field', async () => {
      const view = await render();
      view.button('developers')?.click();
      await view.settle();
      view.config.save.mockResolvedValueOnce({ kind: 'invalid', field: 'roles.dev-heavy.enabled' });
      switchOf(view.root, 'dev-heavy')?.click();
      await view.settle();
      expect(view.root.querySelector('[data-role="dev-heavy"] [data-testid="quick-error"]')).not.toBeNull();
      expect(view.root.querySelector('[data-testid="quick-status"] [data-look="invalid"]')).toBeNull();

      view.config.save.mockResolvedValueOnce({ kind: 'invalid', field: 'roles.pm.model' });
      switchOf(view.root, 'dev-heavy')?.click();
      await view.settle();
      expect(view.root.querySelector('[data-testid="quick-error"]')).toBeNull();
      expect(view.root.querySelector('[data-testid="quick-status"]')?.textContent).toContain(
        'Консоль не приняла это значение.',
      );
    });

    it('keeps the model radios focusable but unavailable while a save is in flight', async () => {
      const view = await render();
      view.button('developers')?.click();
      await view.settle();
      const models = (): HTMLInputElement[] => [
        ...view.root.querySelectorAll<HTMLInputElement>(
          '[data-role="dev-heavy"] [data-testid="quick-model"] input',
        ),
      ];
      let answer!: (result: TeamConfigSaveResult) => void;
      view.config.save.mockReturnValueOnce(new Promise((done) => (answer = done)));
      const before = models().find((input) => input.checked);
      const other = models().find((input) => !input.checked);

      switchOf(view.root, 'dev-heavy')?.click();
      await view.settle();

      expect(
        models().every((input) => !input.disabled && input.getAttribute('aria-disabled') === 'true'),
      ).toBe(true);
      other?.focus();
      other?.click();
      await view.settle();
      expect(document.activeElement).toBe(other);
      expect(other?.checked).toBe(false);
      expect(before?.checked).toBe(true);
      expect(view.config.save).toHaveBeenCalledTimes(1);

      answer({ kind: 'failed' });
      await view.settle();
      expect(models().some((input) => input.hasAttribute('aria-disabled'))).toBe(false);
    });

    it('disables the model of a role that is off', async () => {
      const view = await render({
        config: { schema: 'team-config/v1', roles: { 'dev-heavy': { enabled: false } } },
      });
      view.button('developers')?.click();
      await view.settle();
      const inputs = [
        ...view.root.querySelectorAll<HTMLInputElement>(
          '[data-role="dev-heavy"] [data-testid="quick-model"] input',
        ),
      ];
      expect(inputs.length).toBeGreaterThan(0);
      expect(inputs.every((input) => input.disabled)).toBe(true);
    });
  });

  it('opens a supporting role from the helpers row, a group apart from the graph', async () => {
    const view = await render();
    const helper = view.button('helper:architect');
    expect(helper?.tabIndex).not.toBe(-1);
    helper?.click();
    await view.settle();
    expect(view.root.querySelector('aside[role="dialog"]')?.textContent).toContain('Архитектор');
  });

  it('G0: shows the empty shape while the first read is on its way', async () => {
    const view = await render({ run: null });
    const nodes = [...view.root.querySelectorAll<HTMLButtonElement>('.tg-node')];
    expect(nodes).toHaveLength(9);
    expect(nodes.every((node) => node.disabled)).toBe(true);
    expect(view.root.querySelector('[role="group"]')?.getAttribute('aria-busy')).toBe('true');
    expect(view.root.textContent).toContain('Загружаем команду…');
  });

  it('G9: a failed first read shows the error with Retry; a forbidden one says so', async () => {
    const failed = await render({ reads: [{ ok: false, failure: 'error' }] });
    expect(failed.has('team-graph-error')).toBe(true);
    TestBed.resetTestingModule();
    const forbidden = await render({ reads: [{ ok: false, failure: 'forbidden' }] });
    expect(forbidden.has('team-graph-forbidden')).toBe(true);
  });

  it('G1: never ran — the hint under the graph and no hero', async () => {
    const view = await render({ run: { phase: 'never', step: 0, maxSteps: 20, waitsForOwner: false } });
    expect(view.has('team-graph-hint')).toBe(true);
    expect(view.root.querySelector('tc-team-graph-hero')).toBeNull();
  });

  it('stamps «Влито» on the merge when a merge is seen between two reads, then lifts it', async () => {
    const at = (merged: number) =>
      teamGraphFixture({
        window: 'run',
        merge: { open: 1, passed: 0, waitingVerdicts: 0, blockedCi: 0, merged },
      });
    const view = await render({
      reads: [
        { ok: true, value: at(1) },
        { ok: true, value: at(2) },
      ],
    });
    expect(view.root.querySelector('tc-team-graph-stamp')).toBeNull();
    await vi.advanceTimersByTimeAsync(10_000);
    await view.settle();
    expect(view.root.querySelector('tc-team-graph-stamp')).not.toBeNull();
    expect(view.root.querySelector('tc-team-graph-hero')?.textContent).toContain('2');
    await vi.advanceTimersByTimeAsync(STAMP_MS);
    await view.settle();
    expect(view.root.querySelector('tc-team-graph-stamp')).toBeNull();
  });

  it('G8: a failed refresh keeps the graph, says when it was read, and stops the motion', async () => {
    const live = teamGraphFixture({ window: 'run', roles: { dev: { running: 1, items: [4] } } });
    const view = await render({
      reads: [
        { ok: true, value: live },
        { ok: false, failure: 'offline' },
      ],
    });
    expect(view.root.querySelector('[data-node="developers"]')?.classList).toContain('tg-node--live');
    await vi.advanceTimersByTimeAsync(10_000);
    await view.settle();
    expect(view.has('team-graph-stale')).toBe(true);
    expect(view.root.querySelector('[data-node="developers"]')?.classList).not.toContain('tg-node--live');
    expect(view.root.querySelector('.tg-edges__particle')).toBeNull();
  });

  describe('on the iPhone', () => {
    it('gives «Вы» way to the questions block and opens the details as a sheet', async () => {
      const graph = teamGraphFixture({ owner: { openQuestions: 2 } });
      const view = await render({ isPhone: true, reads: [{ ok: true, value: graph }] });
      expect(view.button('you')).toBeNull();
      expect(view.has('team-graph-questions')).toBe(true);
      view.button('qa')?.click();
      await view.settle();
      expect(view.sheet.open).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ title: 'QA' }),
      );
      expect(view.root.querySelector('aside[role="dialog"]')).toBeNull();
    });
  });
});
