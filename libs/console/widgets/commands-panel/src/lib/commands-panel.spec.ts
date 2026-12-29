import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ProjectsStore } from '@console/entities/project';
import { PushStore, type PushView } from '@console/entities/push';
import { TeamStatusStore } from '@console/entities/team-run';
import { SnoozeCommands, type SnoozeOutcome } from '@console/features/snooze';
import { RequestChange } from '@console/features/request-change';
import { SprintControls } from '@console/features/sprint-controls';
import { ProjectStops } from '@console/features/stop-account';
import { TeamCommands, type CommandOutcome } from '@console/features/team-commands';
import { NetworkStatus } from '@console/shared/api';
import { provideConsoleI18n } from '@console/shared/i18n';
import { Toaster } from '@console/shared/ui';
import { PROBLEM_TYPE_PREFIX, type ProjectDto, type TeamStatusDto } from '@shared/contracts';
import { CommandsPanel, type CommandsProject } from './commands-panel';
import { PausedBanner } from './paused-banner';

const PROJECT: CommandsProject = { slug: 'tc', name: 'Team Console', repo: 'geeera/team-console' };

function status(overrides: Partial<TeamStatusDto> = {}): TeamStatusDto {
  const secrets = (slot: string) => ({ token: `SLOT_TOKEN_TC_${slot}`, routine: `SLOT_ROUTINE_TC_${slot}` });
  return {
    state: 'running',
    pausedAt: null,
    runLogUrl: 'https://github.com/geeera/team-console/issues/22',
    ownerConnected: true,
    environment: 'stage',
    snooze: { snoozed: false },
    checkedAt: new Date().toISOString(),
    sprint: null,
    progress: null,
    calendar: null,
    pendingRequests: 0,
    pauseHolds: true,
    pauseLiftsAtNextRun: false,
    budget: null,
    slots: [
      {
        slot: 'pm',
        setup: 'present',
        secrets: secrets('PM'),
        lastRun: { at: new Date().toISOString(), state: 'finished' },
        lock: null,
      },
      {
        slot: 'dev',
        setup: 'present',
        secrets: secrets('DEV'),
        lastRun: null,
        lock: {
          kind: 'started',
          runId: 'r1',
          since: new Date().toISOString(),
          until: new Date(Date.now() + 3_600_000).toISOString(),
        },
      },
      { slot: 'qa', setup: 'missing', secrets: secrets('QA'), lastRun: null, lock: null },
    ],
    ...overrides,
  };
}

@Component({
  imports: [CommandsPanel, PausedBanner],
  template: `<tc-paused-banner [project]="project" /><tc-commands-panel [project]="project" />`,
})
class Host {
  readonly project = PROJECT;
}

describe('CommandsPanel', () => {
  let commands: {
    pause: ReturnType<typeof vi.fn>;
    resume: ReturnType<typeof vi.fn>;
    run: ReturnType<typeof vi.fn>;
  };
  let sprintControls: { moveDemo: ReturnType<typeof vi.fn>; startNext: ReturnType<typeof vi.fn> };
  let requestChange: { ask: ReturnType<typeof vi.fn> };
  let online: ReturnType<typeof signal<boolean>>;
  let toasts: string[];
  let pushView: ReturnType<typeof signal<PushView>>;
  let snoozing: {
    snooze: ReturnType<typeof vi.fn>;
    turnBackOn: ReturnType<typeof vi.fn>;
    untilText: (until: string) => string;
  };

  async function render(initial: TeamStatusDto, tracker?: ProjectDto['tracker']) {
    const done: CommandOutcome = {
      tone: 'positive',
      verb: 'Отправлено: разработка',
      detail: null,
      runLogUrl: null,
      at: new Date().toISOString(),
    };
    commands = {
      pause: vi.fn(async () => done),
      resume: vi.fn(async () => done),
      run: vi.fn(async () => done),
    };
    sprintControls = { moveDemo: vi.fn(async () => done), startNext: vi.fn(async () => done) };
    requestChange = { ask: vi.fn(async () => ({ ...done, verb: 'Просьба по #7 записана' })) };
    online = signal(true);
    toasts = [];
    pushView = signal<PushView>('on');
    const snoozed: SnoozeOutcome = {
      tone: 'positive',
      verb: 'Уведомления Team Console отложены до завтра 09:00',
      detail: null,
      runLogUrl: null,
      at: new Date().toISOString(),
    };
    snoozing = {
      snooze: vi.fn(async () => snoozed),
      turnBackOn: vi.fn(async () => ({ ...snoozed, verb: 'Уведомления Team Console снова включены' })),
      untilText: () => 'завтра 09:00',
    };
    await TestBed.configureTestingModule({
      imports: [Host],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideConsoleI18n(),
        { provide: TeamCommands, useValue: commands },
        { provide: SprintControls, useValue: sprintControls },
        { provide: RequestChange, useValue: requestChange },
        { provide: NetworkStatus, useValue: { online } },
        { provide: Toaster, useValue: { show: (text: string) => toasts.push(text) } },
        { provide: PushStore, useValue: { view: pushView, refresh: async () => undefined } },
        { provide: SnoozeCommands, useValue: snoozing },
      ],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const store = TestBed.inject(TeamStatusStore);
    store.slug.set('tc');
    store.status.set(initial);
    store.phase.set('ready');
    if (tracker !== undefined) {
      vi.spyOn(TestBed.inject(ProjectsStore), 'bySlug').mockReturnValue({
        slug: 'tc',
        tracker,
      } as ProjectDto);
    }
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    return { fixture, root: fixture.nativeElement as HTMLElement, store };
  }

  const text = (element: Element | null | undefined): string =>
    element?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  it('says the state in words and draws one row per slot with its line or why it is off', async () => {
    const { root } = await render(status());
    expect(text(root.querySelector('[data-testid="team-state"]'))).toBe('В работе');
    expect(root.querySelector('[data-testid="paused-banner"]')).toBeNull();

    const pm = root.querySelector('[data-slot="pm"]');
    expect(text(pm?.querySelector('.cmd__line'))).toMatch(/^Последний: сегодня \d\d:\d\d, успешно$/);
    expect(pm?.querySelector('button')?.getAttribute('aria-disabled')).toBeNull();

    const dev = root.querySelector('[data-slot="dev"] button');
    expect(dev?.getAttribute('aria-disabled')).toBe('true');
    expect(text(root.querySelector('[data-slot="dev"] .cmd__line'))).toMatch(
      /^Идёт с \d\d:\d\d\. Второй запуск — не раньше/,
    );

    const qa = root.querySelector('[data-slot="qa"] button') as HTMLButtonElement;
    expect(qa.getAttribute('aria-disabled')).toBe('true');
    const why = root.querySelector(`#${qa.getAttribute('aria-describedby')?.split(' ')[0]}`);
    expect(text(why)).toBe('Не настроено: у этой рутины нет токена запуска');
    qa.click();
    expect(commands.run).not.toHaveBeenCalled();
  });

  it('#1545: a console-tracker project offers the board’s runs and the schedule, never the routine setup or rows', async () => {
    const { root } = await render(
      status({
        ownerConnected: false,
        runLogUrl: null,
        consoleTeam: { activity: 'idle', runnerAvailability: 'ready' },
      }),
      'console',
    );
    expect(root.querySelector('[data-testid="setup-card"]')).toBeNull();
    expect(root.querySelector('[data-slot]')).toBeNull();
    expect(text(root.querySelector('[data-testid="team-state"]'))).toBe('Не работает: прогон не запущен');
    // #1571: never the green «at work» dot beside an idle team.
    expect(root.querySelector('[data-testid="team-state-dot"]')?.classList).toContain('cp-dot--neutral');
    expect(root.querySelector('[data-testid="tracker-board-runs"]')?.getAttribute('href')).toBe(
      '/p/tc/board?tab=runs',
    );
    expect(root.querySelector('[data-testid="tracker-schedule"]')?.getAttribute('href')).toBe(
      '/settings/projects/tc/team',
    );
    // Pause writes team_state: no GitHub connection needed, and the hint names the runners, not routines.
    const pause = root.querySelector('[data-testid="team-command"]') as HTMLButtonElement;
    expect(pause.getAttribute('aria-disabled')).toBeNull();
    expect(text(root.querySelector('.cmd__hint'))).toContain('Раннеры не будут брать задания');
  });

  it.each([
    ['paused', 'Стоит: раннер на паузе'],
    ['limited', 'Стоит: раннер упёрся в лимит аккаунта'],
  ] as const)(
    '#1545: a console-tracker team whose runners are %s is not «В работе», with an amber dot',
    async (runnerAvailability, words) => {
      const { root } = await render(
        status({ consoleTeam: { activity: 'working', runnerAvailability } }),
        'console',
      );
      expect(text(root.querySelector('[data-testid="team-state"]'))).toBe(words);
      expect(root.querySelector('[data-testid="team-state-dot"]')?.classList).toContain('cp-dot--paused');
    },
  );

  it('#1545: a console-tracker team without a runner online is not «В работе»', async () => {
    const { root } = await render(
      status({ consoleTeam: { activity: 'working', runnerAvailability: 'offline' } }),
      'console',
    );
    expect(text(root.querySelector('[data-testid="team-state"]'))).toBe('Стоит: раннер не в сети');
  });

  it('#218: the status card shows the sprint, its freeze and progress; the Sprint group moves the demo', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const { fixture, root } = await render(
      status({
        sprint: {
          number: 4,
          title: 'Sprint 04',
          due: '2026-10-14',
          freeze: { from: '2026-10-12', to: '2026-10-14' },
          next: { number: 5, title: 'Sprint 05', due: '2026-10-28' },
        },
        progress: { done: 3, total: 8 },
        calendar: {
          today: today < '2026-10-12' ? today : '2026-10-05',
          freezeDays: 2,
          nextTitle: 'Sprint 06',
        },
      }),
    );
    expect(text(root.querySelector('[data-testid="status-sprint"]'))).toMatch(
      /^Sprint 04 · демо 14 октября заморозка 12\s?–\s?14 октября$/,
    );
    expect(text(root.querySelector('[data-testid="status-progress"]'))).toBe('3 из 8');
    expect(text(root.querySelector('[data-sprint="next"] .cmd__line'))).toBe(
      'Sprint 05 уже создан: демо 28 октября',
    );
    expect(root.querySelector('[data-testid="sprint-next"]')).toBeNull();
    const move = root.querySelector('[data-testid="sprint-demo"]') as HTMLButtonElement;
    expect(move.getAttribute('aria-label')).toBe('Перенести демо Sprint 04');
    move.click();
    await fixture.whenStable();
    expect(sprintControls.moveDemo).toHaveBeenCalledWith({ slug: 'tc', name: 'Team Console' });
  });

  it('#218: without the GitHub connection the sprint commands say why and do nothing', async () => {
    const { root } = await render(
      status({
        ownerConnected: false,
        calendar: { today: '2026-10-05', freezeDays: 2, nextTitle: 'Sprint 01' },
      }),
    );
    expect(text(root.querySelector('[data-testid="status-sprint"]'))).toBe('Текущего спринта нет');
    const next = root.querySelector('[data-testid="sprint-next"]') as HTMLButtonElement;
    expect(next.getAttribute('aria-disabled')).toBe('true');
    next.click();
    expect(sprintControls.startNext).not.toHaveBeenCalled();
  });

  it('shows the setup card for the missing slot only, with copyable commands for this checkout and the token warning', async () => {
    const { fixture, root } = await render(status());
    const card = root.querySelector('[data-testid="setup-card"]') as HTMLElement;
    expect(text(card.querySelector('h4'))).toBe('Запуск отсюда не настроен: проверка (QA)');
    const how = card.querySelector('[aria-expanded]') as HTMLButtonElement;
    expect(how.getAttribute('aria-expanded')).toBe('false');
    how.click();
    await fixture.whenStable();
    expect([...card.querySelectorAll('code')].map(text)).toEqual([
      'npx wrangler secret put SLOT_ROUTINE_TC_QA --env stage --config apps/api/wrangler.jsonc',
      'npx wrangler secret put SLOT_TOKEN_TC_QA --env stage --config apps/api/wrangler.jsonc',
    ]);
    expect(text(card)).toContain('в папке team-console, в терминале, где уже выполнен npx wrangler login');
    expect(text(card.querySelector('.cp-warn'))).toBe(
      'Вставляйте токен только в это скрытое поле — никогда в чат, issue или агенту. Если он утёк, перевыпустите его в Claude Code: старый перестанет работать.',
    );
  });

  it('runs a slot through one confirmation and shows the result note with focus on it', async () => {
    const { fixture, root } = await render(status());
    (root.querySelector('[data-slot="pm"] button') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(commands.run).toHaveBeenCalledWith({ slug: 'tc', name: 'Team Console' }, 'pm');
    const note = root.querySelector('.cp-result') as HTMLElement;
    expect(text(note)).toContain('Отправлено: разработка');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.activeElement).toBe(note);
  });

  it('pause needs the GitHub connection; Run now does not', async () => {
    const { root } = await render(status({ ownerConnected: false }));
    const team = root.querySelector('[data-testid="team-command"]') as HTMLButtonElement;
    expect(team.getAttribute('aria-disabled')).toBe('true');
    expect(text(root.querySelector('.cmd--team .cmd__why'))).toBe('Сначала подключите GitHub');
    team.click();
    expect(commands.pause).not.toHaveBeenCalled();
    expect(root.querySelector('[data-slot="pm"] button')?.getAttribute('aria-disabled')).toBeNull();
  });

  it('#366: without the GitHub connection the note says so and offers Connect GitHub right after its text', async () => {
    const { root } = await render(status({ ownerConnected: false }));
    const note = root.querySelector('[data-testid="cp-not-connected"]') as HTMLElement;
    expect(text(note.querySelector('[tc-banner-text]'))).toBe(
      'GitHub не подключён: пауза, возобновление, команды спринта, пакетное одобрение и просьбы PM выключены. «Запустить сейчас» работает.',
    );
    expect(text(note)).not.toContain('Настройки › Проекты');
    expect(note.querySelector('a')).toBeNull();
    const focusable = [...note.querySelectorAll('a, button')];
    expect(focusable).toHaveLength(1);
    expect(text(focusable[0] as HTMLElement)).toBe('Подключить GitHub');
    expect(focusable[0]?.closest('tc-connect-github-button')).not.toBeNull();
    for (const why of ['.cmd--team .cmd__why', '[id$="-ask-why"]']) {
      expect(text(root.querySelector(why))).toBe('Сначала подключите GitHub');
    }
  });

  it('paused by the owner: a banner with Resume, the team row resumes, run rows say resume first', async () => {
    const { fixture, root } = await render(
      status({ state: 'paused-by-owner', pausedAt: new Date().toISOString() }),
    );
    const banner = root.querySelector('[data-testid="paused-banner"]') as HTMLElement;
    expect(banner.classList).toContain('tc-banner--warning');
    expect(text(banner)).toMatch(
      /^Team Console на паузе с \d\d:\d\d\. Прогоны по расписанию сразу завершаются без работы\./,
    );
    expect(text(root.querySelector('[data-slot="pm"] .cmd__why'))).toBe('Сначала возобновите разработку');

    (root.querySelector('[data-testid="team-command"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(commands.resume).toHaveBeenCalledTimes(1);

    (banner.querySelector('[data-testid="banner-resume"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(commands.resume).toHaveBeenCalledTimes(2);
    expect(toasts).toEqual(['Отправлено: разработка']);
  });

  it('#141: where a console pause would not hold, Pause is off and says why; the other commands work', async () => {
    const { root } = await render(status({ pauseHolds: false }));
    const team = root.querySelector('[data-testid="team-command"]') as HTMLButtonElement;
    expect(team.getAttribute('aria-disabled')).toBe('true');
    const why = root.querySelector('[data-testid="team-why"]');
    expect(text(why)).toBe(
      'Пауза из консоли здесь не удержится: журнал запусков завела команда. Поставьте паузу из чата команды (навык pause)',
    );
    expect(team.getAttribute('aria-describedby')?.split(' ')).toContain(why?.id);
    team.click();
    expect(commands.pause).not.toHaveBeenCalled();
    expect(root.querySelector('[data-testid="ask-command"]')?.getAttribute('aria-disabled')).toBeNull();
    expect(root.querySelector('[data-slot="pm"] button')?.getAttribute('aria-disabled')).toBeNull();
  });

  it('#141: a pause the team does not count is never "paused by you", and Resume still works', async () => {
    const { fixture, root } = await render(
      status({
        state: 'paused-by-owner',
        pausedAt: new Date().toISOString(),
        pauseHolds: false,
        pauseLiftsAtNextRun: true,
      }),
    );
    expect(text(root.querySelector('[data-testid="team-state"]'))).toBe(
      'На паузе, но следующий прогон её снимет: команда эту паузу не учитывает',
    );
    expect(text(root.querySelector('[data-testid="paused-banner"]'))).toContain(
      'Следующий прогон по расписанию снимет паузу: команда её не учитывает.',
    );
    expect(root.querySelector('[data-testid="team-why"]')).toBeNull();
    (root.querySelector('[data-testid="team-command"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(commands.resume).toHaveBeenCalledTimes(1);
  });

  it('paused by the team: a clay banner with the run log', async () => {
    const { root } = await render(status({ state: 'paused-by-team' }));
    const banner = root.querySelector('[data-testid="paused-banner"]') as HTMLElement;
    expect(banner.classList).toContain('tc-banner--danger');
    expect(banner.querySelector('a')?.getAttribute('href')).toBe(
      'https://github.com/geeera/team-console/issues/22',
    );
    expect(text(root.querySelector('[data-testid="team-state"]'))).toBe(
      'Остановилась сама: три прогона подряд упали',
    );
  });

  it('paused by the budget (#738): an ochre banner that says what starts it again, and Resume', async () => {
    const { fixture, root } = await render(
      status({ state: 'paused-by-budget', pausedAt: new Date().toISOString() }),
    );
    const banner = root.querySelector('[data-testid="paused-banner"]') as HTMLElement;
    expect(banner.classList).toContain('tc-banner--warning');
    expect(text(banner)).toContain(
      'Team Console: бюджет месяца исчерпан. Новые задачи не начнутся. Чтобы продолжить в этом месяце, выберите «Возобновить на этот месяц» в «Ждут вас» или увеличьте бюджет.',
    );
    expect(banner.querySelector('a')).toBeNull();
    expect(text(root.querySelector('[data-testid="team-state"]'))).toBe(
      'Остановилась: бюджет месяца исчерпан',
    );
    expect(text(root.querySelector('[data-slot="pm"] .cmd__why'))).toBe('Сначала возобновите разработку');
    (root.querySelector('[data-testid="team-command"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(commands.resume).toHaveBeenCalledTimes(1);
    expect(commands.pause).not.toHaveBeenCalled();
  });

  it('#1614: a jobs pause on GitHub’s tracker is said, and Resume works without the GitHub connection', async () => {
    const pausedAt = new Date().toISOString();
    const { fixture, root } = await render(
      status({
        state: 'paused-by-team',
        pausedAt,
        ownerConnected: false,
        pauses: [{ source: 'console', state: 'paused-by-team', pausedAt }],
      }),
    );
    expect(text(root.querySelector('[data-testid="team-state"]'))).toBe(
      'Остановилась сама: три прогона подряд упали',
    );
    const resume = root.querySelector('[data-testid="team-command"]') as HTMLButtonElement;
    expect(resume.getAttribute('aria-disabled')).toBeNull();
    resume.click();
    await fixture.whenStable();
    expect(commands.resume).toHaveBeenCalledTimes(1);

    const banner = root.querySelector('[data-testid="banner-resume"]') as HTMLButtonElement;
    expect(banner.getAttribute('aria-disabled')).toBeNull();
    banner.click();
    await fixture.whenStable();
    expect(commands.resume).toHaveBeenCalledTimes(2);
  });

  it('#1614: a run-log pause and a jobs pause are both said, and lifting the run log’s needs GitHub', async () => {
    const pausedAt = new Date().toISOString();
    const { root } = await render(
      status({
        state: 'paused-by-team',
        pausedAt,
        ownerConnected: false,
        pauses: [
          { source: 'console', state: 'paused-by-team', pausedAt },
          { source: 'run-log', state: 'paused-by-owner', pausedAt },
        ],
      }),
    );
    const state = text(root.querySelector('[data-testid="team-state"]'));
    expect(state).toContain('Остановилась сама: три прогона подряд упали. На паузе по вашей просьбе с');
    const banner = text(root.querySelector('[data-testid="paused-banner"]'));
    expect(banner).toContain('команда остановилась сама');
    expect(banner).toContain('на паузе с');
    for (const id of ['team-command', 'banner-resume']) {
      expect(root.querySelector(`[data-testid="${id}"]`)?.getAttribute('aria-disabled')).toBe('true');
    }
  });

  it('#1627: an unusable run log is named, Resume works, Run now is off for the log’s sake', async () => {
    const pausedAt = new Date().toISOString();
    const { fixture, root } = await render(
      status({
        state: 'paused-by-team',
        pausedAt,
        ownerConnected: false,
        runLogUrl: null,
        runLogProblem: 'ambiguous',
        pauses: [{ source: 'console', state: 'paused-by-team', pausedAt }],
      }),
    );
    expect(text(root.querySelector('[data-testid="cp-run-log-problem"]'))).toContain(
      'У проекта несколько журналов запусков',
    );
    expect(text(root.querySelector('[data-slot="pm"] .cmd__why'))).toBe(
      'Журнал запусков нельзя использовать',
    );
    expect(root.querySelector('[data-testid="run-pm"]')?.getAttribute('aria-disabled')).toBe('true');
    // The console's own pause needs no GitHub connection, so the note does not list Resume as off.
    expect(text(root.querySelector('[data-testid="cp-not-connected"] [tc-banner-text]'))).toBe(
      'GitHub не подключён: команды спринта, пакетное одобрение и просьбы PM выключены. Возобновление работает.',
    );
    (root.querySelector('[data-testid="team-command"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(commands.resume).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['ambiguous', 'У проекта несколько журналов запусков'],
    ['untrusted', 'завела не команда и не владелец репозитория'],
  ])('#1627: a status refused for a log that is %s says why and offers no command', async (reason, words) => {
    const { fixture, root, store } = await render(status());
    const refreshed = store.refresh();
    TestBed.inject(HttpTestingController)
      .expectOne('/api/v1/projects/tc/team/status')
      .flush(
        { type: `${PROBLEM_TYPE_PREFIX}run-log-missing`, title: 'x', status: 409, reason },
        { status: 409, statusText: 'Conflict' },
      );
    await refreshed;
    await fixture.whenStable();
    expect(text(root.querySelector('tc-state-block'))).toContain(words);
    expect(root.querySelector('[data-testid="team-command"]')).toBeNull();
  });

  it('offline: every command is off and says so', async () => {
    const { fixture, root } = await render(status());
    online.set(false);
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="team-command"]')?.getAttribute('aria-disabled')).toBe('true');
    expect(text(root.querySelector('[data-slot="pm"] .cmd__why'))).toBe('Нет сети');
    expect(text(root.querySelector('.cp-note'))).toMatch(/^Нет сети\. Статус на/);
  });

  it('#219: Issues — Ask the PM opens the picker, counts the pending requests and reports the result', async () => {
    const { fixture, root } = await render(status({ pendingRequests: 2 }));
    const group = root.querySelector('[data-testid="issues-group"]') as HTMLElement;
    expect(text(group.querySelector('h3'))).toBe('Задачи');
    expect(text(group)).toContain('PM прочитает просьбу на ближайшем планировании.');
    expect(text(group.querySelector('[data-testid="ask-pending"]'))).toBe('Ждут ответа PM: 2');
    const button = group.querySelector('[data-testid="ask-command"]') as HTMLButtonElement;
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    button.click();
    await fixture.whenStable();
    expect(requestChange.ask).toHaveBeenCalledWith({ slug: 'tc', name: 'Team Console' });
    expect(text(root.querySelector('.cp-result'))).toContain('Просьба по #7 записана');
  });

  it('#219: without the GitHub connection Ask the PM says why and opens nothing', async () => {
    const { fixture, root } = await render(status({ ownerConnected: false }));
    const button = root.querySelector('[data-testid="ask-command"]') as HTMLButtonElement;
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(root.querySelector('[data-testid="ask-pending"]')).toBeNull();
    button.click();
    await fixture.whenStable();
    expect(requestChange.ask).not.toHaveBeenCalled();
  });

  it('Notifications: Snooze opens the dialog, and its outcome is the result note (#221)', async () => {
    const { fixture, root } = await render(status());
    const group = root.querySelector('[data-testid="notify-group"]') as HTMLElement;
    expect(text(group.querySelector('h3'))).toBe('Уведомления');
    expect(text(group)).toContain('Пуши по Team Console — на всех ваших устройствах.');
    expect(text(group)).not.toMatch(/дайджест/i);
    const button = group.querySelector('[data-testid="snooze-command"]') as HTMLButtonElement;
    expect(button.getAttribute('aria-label')).toBe('Отложить уведомления Team Console');
    expect(button.getAttribute('aria-disabled')).toBeNull();

    button.click();
    await fixture.whenStable();
    expect(snoozing.snooze).toHaveBeenCalledWith({ slug: 'tc', name: 'Team Console' });
    expect(text(root.querySelector('.cp-result'))).toContain(
      'Уведомления Team Console отложены до завтра 09:00',
    );
  });

  it('snoozed: the struck bell with the words, and one tap turns them back on', async () => {
    const { fixture, root } = await render(
      status({
        snooze: {
          snoozed: true,
          until: new Date(Date.now() + 3_600_000).toISOString(),
          allowsUrgent: true,
          since: new Date().toISOString(),
        },
      }),
    );
    expect(text(root.querySelector('[data-testid="snooze-line"]'))).toBe(
      'Отложены до завтра 09:00. Срочное всё равно приходит.',
    );
    expect(root.querySelector('[data-testid="snooze-line"] tc-icon')?.getAttribute('name')).toBe('bell-off');
    const button = root.querySelector('[data-testid="snooze-command"]') as HTMLButtonElement;
    expect(text(button)).toBe('Включить сейчас');
    expect(button.getAttribute('aria-label')).toBe('Включить уведомления Team Console сейчас');

    button.click();
    await fixture.whenStable();
    expect(snoozing.turnBackOn).toHaveBeenCalledTimes(1);
    expect(snoozing.snooze).not.toHaveBeenCalled();
    expect(text(root.querySelector('.cp-result'))).toContain('Уведомления Team Console снова включены');
  });

  it('snoozed until turned back on with urgent ones muted says both', async () => {
    const { root } = await render(
      status({
        snooze: { snoozed: true, until: null, allowsUrgent: false, since: new Date().toISOString() },
      }),
    );
    expect(text(root.querySelector('[data-testid="snooze-line"]'))).toBe(
      'Отложены, пока не включите. Срочное тоже отложено.',
    );
  });

  it('an expired snooze is not shown, with no other read', async () => {
    const { root } = await render(
      status({
        snooze: {
          snoozed: true,
          until: new Date(Date.now() - 1000).toISOString(),
          allowsUrgent: true,
          since: new Date(Date.now() - 3_600_000).toISOString(),
        },
      }),
    );
    expect(root.querySelector('[data-testid="snooze-line"]')).toBeNull();
    expect(text(root.querySelector('[data-testid="snooze-command"]'))).toBe('Отложить');
  });

  it('push off on this device: Snooze is off, says why and links to Settings; Turn back on still works', async () => {
    const { fixture, root, store } = await render(status());
    pushView.set('off');
    await fixture.whenStable();
    const button = root.querySelector('[data-testid="snooze-command"]') as HTMLButtonElement;
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(text(root.querySelector('[data-testid="snooze-why"]'))).toBe('Пуши на этом устройстве выключены');
    expect(button.getAttribute('aria-describedby')?.split(' ')).toContain(
      root.querySelector('[data-testid="snooze-why"]')?.id,
    );
    const fix = root.querySelector('.cmd__fix a') as HTMLAnchorElement;
    expect(text(fix)).toBe('Включить в Настройках');
    expect(fix.getAttribute('href')).toBe('/settings');
    button.click();
    expect(snoozing.snooze).not.toHaveBeenCalled();

    store.applySnooze('tc', {
      snoozed: true,
      until: null,
      allowsUrgent: true,
      since: new Date().toISOString(),
    });
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="snooze-command"]')?.getAttribute('aria-disabled')).toBeNull();
    expect(root.querySelector('[data-testid="snooze-why"]')).toBeNull();
  });

  it('without a status: loading, then an error with Try again; commands are not drawn', async () => {
    const { fixture, root, store } = await render(status());
    store.status.set(null);
    store.phase.set('error');
    store.problem.set({
      status: 502,
      slug: 'github-unavailable',
      problem: null,
      extensions: {},
      retryAfterSeconds: null,
    });
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="team-command"]')).toBeNull();
    expect(text(root.querySelector('tc-state-block'))).toContain('Не удалось загрузить статус');
  });

  it('#1559: while the account’s work is stopped every run is off and says so before any other reason', async () => {
    const { root, fixture } = await render(status());
    vi.spyOn(TestBed.inject(ProjectStops), 'offReasonOf').mockReturnValue('stop.off.owner');
    TestBed.inject(TeamStatusStore).status.set(status());
    await fixture.whenStable();
    for (const slot of ['pm', 'dev', 'qa']) {
      expect(text(root.querySelector(`[data-slot="${slot}"] .cmd__why`))).toBe(
        'Работа остановлена. Сначала возобновите её.',
      );
      root.querySelector<HTMLButtonElement>(`[data-slot="${slot}"] button`)?.click();
    }
    expect(commands.run).not.toHaveBeenCalled();
  });
});
