import { ApplicationInitStatus, Component, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AccountStopsStore } from '@console/entities/account-stop';
import { ProjectCostApi } from '@console/entities/analytics';
import { JobsStore } from '@console/entities/job';
import {
  idleOrchestrationFixture,
  ORCHESTRATION_FIXTURE_IDS,
  OrchestrationApi,
  OrchestrationRunStore,
  orchestrationRunFixture,
  runJobFixture,
  runHistoryFixture,
  runningOrchestrationFixture,
  runStepFixture,
  type OrchestrationResult,
} from '@console/entities/orchestration';
import { ProjectsStore } from '@console/entities/project';
import { TeamStatusStore } from '@console/entities/team-run';
import { provideConsoleI18n } from '@console/shared/i18n';
import {
  emptyPersistedState,
  memoryPersistedStateStorage,
  PERSISTED_STATE_STORAGE,
  PERSISTED_STATE_WRITE_DELAY_MS,
  type PersistedStateStorage,
  type TeamView,
} from '@console/shared/persisted-state';
import type {
  ProjectDto,
  JobEventDto,
  OrchestrationRunDto,
  OrchestrationRunHistoryDto,
  RunnerAvailability,
  ProjectCostDto,
  TeamState,
} from '@shared/contracts';
import { isLongSummary } from './run-summary';
import { RunView } from './run-view';

type Answer = OrchestrationResult<OrchestrationRunDto>;

@Component({
  imports: [RunView],
  template: `<tc-run-view #view slug="team-console" projectName="team-console" repo="geeera/team-console"
    ><p data-testid="projected-graph">graph</p></tc-run-view
  >`,
})
class Host {
  readonly view = viewChild.required(RunView);
}

const ULID = (n: number): string => `01M6YSNJ0000000000000C${String(n).padStart(4, '0')}`;
const NOW = new Date('2026-12-02T15:00:00.000Z');

interface Setup {
  readonly reads: Answer[];
  readonly canRunNow?: boolean;
  readonly availability?: RunnerAvailability | null;
  readonly teamState?: TeamState;
  readonly events?: ReadonlyMap<string, readonly JobEventDto[]>;
  /** The #1036 cases read the steps; «Схема» is the default (#1155). */
  readonly view?: TeamView;
  readonly history?: OrchestrationRunHistoryDto;
  /** `GET …/cost?run=` (#1326 §9); a failed read by default. */
  readonly cost?: ProjectCostDto;
}

async function render(options: Setup) {
  const reads = [...options.reads];
  const last = reads.at(-1);
  const api = {
    getRun: vi.fn(async () => reads.shift() ?? last ?? new Promise<Answer>(() => undefined)),
    get: vi.fn(async () => ({
      ok: true,
      value: (last?.ok === true ? last.value.orchestration : null) ?? idleOrchestrationFixture(),
    })),
    getRuns: vi.fn(async () => ({ ok: true, value: options.history ?? { runs: [] } })),
    start: vi.fn(),
    stop: vi.fn(),
  };
  const jobs = {
    watch: () => () => undefined,
    refresh: vi.fn(async () => undefined),
    status: signal('ready'),
    refusedKinds: signal([]),
    canRunNow: signal(options.canRunNow ?? true),
    availability: signal(options.availability ?? 'ready'),
    eventsOf: (id: string) => options.events?.get(id) ?? [],
  };
  const costApi = {
    get: vi.fn(async () =>
      options.cost === undefined ? { ok: false, failure: 'error' } : { ok: true, value: options.cost },
    ),
  };
  const storage: PersistedStateStorage = memoryPersistedStateStorage(
    JSON.stringify({ ...emptyPersistedState(), teamView: options.view ?? 'steps' }),
  );
  TestBed.configureTestingModule({
    imports: [Host],
    providers: [
      { provide: PERSISTED_STATE_STORAGE, useValue: storage },
      provideConsoleI18n(),
      provideRouter([]),
      { provide: OrchestrationApi, useValue: api },
      { provide: ProjectCostApi, useValue: costApi },
      {
        provide: TeamStatusStore,
        useValue: {
          slug: signal('team-console'),
          status: signal({ state: options.teamState ?? 'running' }),
        },
      },
    ],
  });
  TestBed.overrideComponent(RunView, {
    set: { providers: [OrchestrationRunStore, { provide: JobsStore, useValue: jobs }] },
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(Host);
  const root = fixture.nativeElement as HTMLElement;
  const settle = async (): Promise<void> => {
    for (let index = 0; index < 5; index += 1) {
      await vi.advanceTimersByTimeAsync(0);
    }
    fixture.detectChanges();
    await fixture.whenStable();
  };
  fixture.detectChanges();
  await settle();
  const text = (testId: string): string =>
    root.querySelector(`[data-testid="${testId}"]`)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const has = (testId: string): boolean => root.querySelector(`[data-testid="${testId}"]`) !== null;
  const store = fixture.debugElement.children[0]?.injector.get(OrchestrationRunStore);
  return { fixture, root, api, costApi, text, has, settle, store, storage };
}

const ok = (value: OrchestrationRunDto): Answer => ({ ok: true, value });

describe('RunView (#1036)', () => {
  let visibility: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(NOW);
    visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  });

  afterEach(() => {
    visibility.mockRestore();
    vi.useRealTimers();
  });

  it('S0: no run ever — the idle line and Start, no steps', async () => {
    const view = await render({
      reads: [
        ok(
          orchestrationRunFixture({
            orchestration: idleOrchestrationFixture(),
            steps: [],
            startedAt: null,
            updatedAt: null,
          }),
        ),
      ],
    });
    expect(view.text('run-now')).toContain('Команда сейчас не работает');
    expect(view.has('run-steps')).toBe(false);
    expect(view.has('run-last')).toBe(false);
    expect(view.root.querySelector('h2')?.textContent).toContain('Команда');
    expect(view.text('orchestration-action')).toContain('Запустить команду');
  });

  it('#1423 O8: one header row — the view switch and Start beside the title, no second analytics link', async () => {
    const view = await render({ reads: [ok(orchestrationRunFixture())] });
    const row = view.root.querySelector('.run-view__heading-row') as HTMLElement;
    expect(row.querySelector('h2')).not.toBeNull();
    const tools = row.querySelector('.run-view__tools') as HTMLElement;
    expect(tools.querySelector('[data-testid="run-view-switch"]')).not.toBeNull();
    expect(tools.querySelector('[data-testid="orchestration-action"]')).not.toBeNull();
    // The switch keeps its name for assistive tech, without a «Вид» line over it.
    expect(tools.querySelector('legend')?.classList).toContain('tc-sr-only');
    expect(view.has('run-analytics')).toBe(false);
  });

  it('S1: the first step queued, and the line for an away runner', async () => {
    const view = await render({ reads: [ok(orchestrationRunFixture())], availability: 'offline' });
    expect(view.text('run-now')).toBe('Прогон начинается: первый шаг в очереди.');
    expect(view.text('run-starting-offline')).toContain('Первый шаг начнётся, когда раннер вернётся.');
    expect(view.text('run-chip')).toBe('Идёт · шаг 1 из 20');
    expect(view.text('orchestration-action')).toContain('Остановить');
  });

  it('S3: children work — the tally in numbers, the step open with its children, PR links from numbers', async () => {
    const run = orchestrationRunFixture({
      orchestration: runningOrchestrationFixture({
        steps: 3,
        liveStepId: null,
        children: { queued: 1, running: 1, finished: 3, failed: 0 },
      }),
      startedAt: new Date(NOW.getTime() - 72 * 60_000).toISOString(),
      steps: [
        runStepFixture({
          n: 3,
          children: [
            {
              job: runJobFixture({
                id: ULID(1),
                kind: 'task',
                role: 'dev',
                state: 'running',
                items: [412],
                startedAt: new Date(NOW.getTime() - 18 * 60_000).toISOString(),
                leaseUntil: new Date(NOW.getTime() + 60_000).toISOString(),
                result: null,
              }),
              prNumber: 455,
            },
            {
              job: runJobFixture({ id: ULID(2), kind: 'task', role: 'dev', state: 'queued', items: [420] }),
              prNumber: null,
            },
          ],
        }),
        runStepFixture({ n: 2, job: runJobFixture({ id: ULID(9) }) }),
      ],
    });
    const event: JobEventDto = {
      seq: 1,
      at: NOW.toISOString(),
      level: 'info',
      kind: 'log',
      payload: { message: 'pnpm test: 41 passed' },
    };
    const view = await render({ reads: [ok(run)], events: new Map([[ULID(1), [event]]]) });
    expect(view.text('run-now')).toBe('Разработчики работают: в работе 1, в очереди 1, готово 3.');
    expect(view.text('run-tally')).toContain('в работе 1 · в очереди 1 · готово 3 · сбоев 0');
    expect(view.text('run-started')).toMatch(/^Начат \d\d:\d\d · идёт 1 ч 12 мин$/);
    const toggles = view.root.querySelectorAll('[data-testid="run-step-toggle"]');
    expect(toggles[0]?.getAttribute('aria-expanded')).toBe('true');
    expect(toggles[1]?.getAttribute('aria-expanded')).toBe('false');
    const children = view.root.querySelectorAll('[data-testid="run-child"]');
    expect(children).toHaveLength(2);
    expect(children[0]?.textContent).toContain('Задача #412');
    expect(children[0]?.textContent).toContain('идёт 18 мин');
    const pr = children[0]?.querySelector('[data-testid="run-child-pr"]');
    expect(pr?.getAttribute('href')).toBe('https://github.com/geeera/team-console/pull/455');
    expect(children[0]?.querySelector('[data-testid="job-event"]')?.textContent).toContain('41 passed');
    // The steps list counts down with visible numbers.
    expect(view.root.querySelector('ol[reversed]')).not.toBeNull();

    (toggles[1] as HTMLButtonElement).click();
    await view.settle();
    expect(
      view.root.querySelectorAll('[data-testid="run-step-toggle"]')[1]?.getAttribute('aria-expanded'),
    ).toBe('true');
  });

  it('#1326: a child held by the limits says why in its note, and the summary counts the reset waits', async () => {
    const reset = new Date(NOW.getTime() + 2 * 60 * 60_000).toISOString();
    const held = (id: number, items: number[]) => ({
      job: runJobFixture({
        id: ULID(id),
        kind: 'task',
        role: 'dev',
        state: 'queued',
        items,
        held: { reason: 'limit-reset', until: reset, cap: 0, runnerId: null },
      }),
      prNumber: null,
    });
    const run = orchestrationRunFixture({
      orchestration: runningOrchestrationFixture({
        liveStepId: null,
        children: { queued: 2, running: 0, finished: 0, failed: 0 },
      }),
      steps: [runStepFixture({ children: [held(1, [412]), held(2, [420])] })],
    });

    const owner = await render({ reads: [ok(run)] });
    expect(owner.text('run-held')).toMatch(/^2 ждут сброса лимита в \d\d:\d\d\s*·\s*Лимиты$/);
    expect(owner.root.querySelector('[data-testid="run-held-limits"]')?.getAttribute('href')).toBe('/limits');
    const notes = owner.root.querySelectorAll('[data-testid="run-child-held"]');
    expect(notes).toHaveLength(2);
    expect(notes[0]?.textContent).toMatch(/Ждёт сброса лимита в \d\d:\d\d/);
    // The row itself is unchanged: the state chip still says queued.
    expect(owner.root.querySelector('[data-testid="run-child"]')?.textContent).toContain('Задача #412');

    TestBed.resetTestingModule();
    const member = await render({ reads: [ok(run)], canRunNow: false });
    expect(member.text('run-held')).toMatch(/^2 ждут сброса лимита в \d\d:\d\d$/);
    expect(member.has('run-held-limits')).toBe(false);
    expect(member.has('job-held-more')).toBe(false);
  });

  it('#1326 §9: the run’s cost for the owner, «по ценам API» on a subscription; a member never asks', async () => {
    const cost: ProjectCostDto = {
      usd: 31.2,
      jobs: 4,
      missing: 0,
      running: 0,
      byFamily: { build: 20, check: 11.2 },
      pricing: 'api-estimate',
      detail: null,
    };
    const owner = await render({ reads: [ok(orchestrationRunFixture())], cost });
    expect(owner.costApi.get).toHaveBeenCalledWith('team-console', {
      kind: 'run',
      run: ORCHESTRATION_FIXTURE_IDS.run,
    });
    expect(owner.text('run-cost')).toMatch(/^Стоимость прогона: 31,20\s\$\s*·\s*по ценам API$/);

    TestBed.resetTestingModule();
    const member = await render({ reads: [ok(orchestrationRunFixture())], cost, canRunNow: false });
    expect(member.costApi.get).not.toHaveBeenCalled();
    expect(member.has('run-cost')).toBe(false);
  });

  it('S4: waiting on the owner comes first, as an alert, with the way to the questions', async () => {
    const view = await render({
      reads: [
        ok(
          orchestrationRunFixture({
            orchestration: runningOrchestrationFixture({
              state: 'waiting-owner',
              waitReason: 'owner',
              liveStepId: null,
            }),
            steps: [
              runStepFixture({
                next: 'owner',
                job: runJobFixture({ result: { metrics: { next: 'owner' } } }),
              }),
            ],
          }),
        ),
      ],
    });
    const block = view.root.querySelector('[data-testid="run-waiting"]');
    expect(block?.getAttribute('role')).toBe('alert');
    expect(block?.textContent).toContain('Ждёт вашего решения');
    expect(view.root.querySelector('[data-testid="run-waiting-cta"]')?.getAttribute('href')).toBe(
      '/p/team-console/questions',
    );
    expect(view.has('run-now')).toBe(false);
  });

  it('S4: a step lost twice says so', async () => {
    const view = await render({
      reads: [
        ok(
          orchestrationRunFixture({
            orchestration: runningOrchestrationFixture({
              state: 'waiting-owner',
              waitReason: 'step-lost',
              liveStepId: null,
            }),
          }),
        ),
      ],
    });
    expect(view.text('run-waiting')).toContain('Шаг команды дважды прервался');
  });

  it('S5: a pause is said under the header with its reason', async () => {
    const view = await render({ reads: [ok(orchestrationRunFixture())], teamState: 'paused-by-team' });
    expect(view.text('run-paused')).toBe(
      'Разработка на паузе: три сбоя подряд. Прогон продолжится после снятия паузы.',
    );
  });

  it('S9: the cap ended the run — the last run card, Start again', async () => {
    const view = await render({
      reads: [
        ok(
          orchestrationRunFixture({
            orchestration: idleOrchestrationFixture(),
            lastRun: {
              runId: ULID(7),
              reason: 'cap',
              endedAt: NOW.toISOString(),
              steps: 20,
              children: { finished: 5, failed: 1, cancelled: 2 },
            },
          }),
        ),
      ],
    });
    expect(view.text('run-last-text')).toContain('достигнут предел — 20 шагов');
    expect(view.text('orchestration-action')).toContain('Запустить команду снова');
    expect(view.has('run-now')).toBe(false);
  });

  it('S10: a failed refresh keeps the story and says from when', async () => {
    const view = await render({
      reads: [ok(orchestrationRunFixture()), { ok: false, failure: { kind: 'error', slug: null } }],
    });
    await view.store?.refresh();
    await view.settle();
    expect(view.text('run-now')).toBe('Прогон начинается: первый шаг в очереди.');
    expect(view.text('run-stale')).toContain('Не удалось обновить — показаны данные на');
  });

  it('S11 and S12: a silent runner on a held job, and a run that stopped moving', async () => {
    const lapsed = await render({
      reads: [
        ok(
          orchestrationRunFixture({
            steps: [
              runStepFixture({
                job: runJobFixture({
                  state: 'running',
                  result: null,
                  leaseUntil: new Date(NOW.getTime() - 1000).toISOString(),
                }),
                next: null,
              }),
            ],
          }),
        ),
      ],
    });
    expect(lapsed.has('run-step-lapsed')).toBe(true);
    TestBed.resetTestingModule();

    const stalled = await render({
      reads: [
        ok(
          orchestrationRunFixture({
            orchestration: runningOrchestrationFixture({ liveStepId: null }),
            steps: [runStepFixture()],
            updatedAt: new Date(NOW.getTime() - 11 * 60_000).toISOString(),
          }),
        ),
      ],
    });
    expect(stalled.text('run-stalled')).toContain('Прогон давно не двигается');
    expect(stalled.has('run-now')).toBe(false);
  });

  it('S14: a member reads the run without controls', async () => {
    const view = await render({ reads: [ok(orchestrationRunFixture())], canRunNow: false });
    expect(view.has('orchestration-action')).toBe(false);
    expect(view.text('run-member')).toContain('Прогон запустил владелец аккаунта');
  });

  it('S15: a failed first read and a forbidden one are state blocks', async () => {
    const failed = await render({ reads: [{ ok: false, failure: { kind: 'error', slug: null } }] });
    expect(failed.has('run-error')).toBe(true);
    TestBed.resetTestingModule();
    const forbidden = await render({ reads: [{ ok: false, failure: { kind: 'forbidden', slug: null } }] });
    expect(forbidden.has('run-forbidden')).toBe(true);
  });

  it('lists the earlier runs under the steps, each opening its story by ?run= (#1242)', async () => {
    const view = await render({
      reads: [ok(orchestrationRunFixture())],
      history: { runs: runHistoryFixture() },
    });
    const links = [...view.root.querySelectorAll<HTMLAnchorElement>('[data-testid="run-history-link"]')];
    expect(links).toHaveLength(2);
    expect(links[0]?.getAttribute('href')).toBe(
      `/p/team-console/run?run=${ORCHESTRATION_FIXTURE_IDS.olderRun}`,
    );
    expect(links[1]?.textContent).toContain('20');
  });

  it('draws no history when the latest run is the only one (#1242)', async () => {
    const view = await render({
      reads: [ok(orchestrationRunFixture())],
      history: { runs: runHistoryFixture().slice(0, 1) },
    });
    expect(view.has('run-history')).toBe(false);
    expect(view.has('run-history-error')).toBe(false);
  });

  it('renders runner and model text as text, never markup', async () => {
    const view = await render({
      reads: [
        ok(
          orchestrationRunFixture({
            orchestration: runningOrchestrationFixture({ liveStepId: null }),
            steps: [
              runStepFixture({ job: runJobFixture({ result: { summary: '<img src=x onerror=alert(1)>' } }) }),
            ],
          }),
        ),
      ],
    });
    expect(view.text('run-summary')).toContain('<img src=x onerror=alert(1)>');
    expect(view.root.querySelector('img')).toBeNull();
  });
});

describe('the small parts', () => {
  it('clamps a long summary', () => {
    expect(isLongSummary('short')).toBe(false);
    expect(isLongSummary('x'.repeat(241))).toBe(true);
  });
});

describe('RunView announcements (#1036 §6)', () => {
  let visibility: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(NOW);
    visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  });

  afterEach(() => {
    visibility.mockRestore();
    vi.useRealTimers();
  });

  it('says a transition once, and leaves a waiting run to its alert', async () => {
    const waiting = orchestrationRunFixture({
      orchestration: runningOrchestrationFixture({
        state: 'waiting-owner',
        waitReason: 'owner',
        liveStepId: null,
      }),
    });
    const view = await render({ reads: [ok(orchestrationRunFixture()), ok(waiting)] });
    expect(view.text('run-announcement')).toBe('');
    await view.store?.refresh();
    await view.settle();
    expect(view.has('run-waiting')).toBe(true);
    expect(view.text('run-announcement')).toBe('');
  });

  it('announces the step starting after the run began', async () => {
    const step = orchestrationRunFixture({
      steps: [runStepFixture({ job: runJobFixture({ state: 'running', result: null }), next: null })],
    });
    const view = await render({ reads: [ok(orchestrationRunFixture()), ok(step)] });
    await view.store?.refresh();
    await view.settle();
    expect(view.text('run-announcement')).toBe(
      'Шаг 1 из 20: команда разбирает очередь и решает, что делать дальше.',
    );
  });
});

describe('RunView keeps the reader’s place', () => {
  let visibility: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(NOW);
    visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  });

  afterEach(() => {
    visibility.mockRestore();
    vi.useRealTimers();
  });

  it('keeps a step open that was the newest when a newer step arrives', async () => {
    const first = runStepFixture({ n: 1, job: runJobFixture({ id: ULID(1) }) });
    const second = runStepFixture({
      n: 2,
      job: runJobFixture({ id: ULID(2), state: 'queued', result: null }),
      next: null,
    });
    const view = await render({
      reads: [
        ok(orchestrationRunFixture({ steps: [first] })),
        ok(orchestrationRunFixture({ steps: [second, first] })),
      ],
    });
    await view.store?.refresh();
    await view.settle();
    const toggles = view.root.querySelectorAll('[data-testid="run-step-toggle"]');
    expect([...toggles].map((toggle) => toggle.getAttribute('aria-expanded'))).toEqual(['true', 'true']);
  });
});

describe('RunView «Схема · Шаги» (#1155)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(NOW);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('shows the projected graph instead of the steps, and remembers a switch to the steps on the device', async () => {
    const view = await render({ reads: [ok(orchestrationRunFixture())], view: 'graph' });
    expect(view.has('projected-graph')).toBe(true);
    expect(view.has('run-steps')).toBe(false);
    expect(view.has('run-tally')).toBe(false);
    const steps = view.root.querySelector<HTMLInputElement>(
      '[data-testid="run-view-switch"] input[value="steps"]',
    );
    expect(view.root.querySelector<HTMLInputElement>('input[value="graph"]')?.checked).toBe(true);
    steps?.click();
    await view.settle();
    expect(view.has('run-steps')).toBe(true);
    await vi.advanceTimersByTimeAsync(PERSISTED_STATE_WRITE_DELAY_MS);
    expect(JSON.parse(view.storage.read() ?? '{}').teamView).toBe('steps');
  });

  it('hands the graph the run: moving, waiting for the owner, paused, never run', async () => {
    const running = await render({ reads: [ok(orchestrationRunFixture())], view: 'graph' });
    expect(running.fixture.componentInstance.view().graphRun()).toMatchObject({
      phase: 'running',
      maxSteps: 20,
    });
    TestBed.resetTestingModule();
    const waiting = await render({
      view: 'graph',
      reads: [
        ok(
          orchestrationRunFixture({
            orchestration: runningOrchestrationFixture({
              state: 'waiting-owner',
              waitReason: 'owner',
              liveStepId: null,
            }),
          }),
        ),
      ],
    });
    expect(waiting.fixture.componentInstance.view().graphRun()).toMatchObject({
      phase: 'waiting',
      waitsForOwner: true,
    });
    TestBed.resetTestingModule();
    const paused = await render({
      view: 'graph',
      reads: [ok(orchestrationRunFixture())],
      teamState: 'paused-by-team',
    });
    expect(paused.fixture.componentInstance.view().graphRun()?.phase).toBe('paused');
    TestBed.resetTestingModule();
    const never = await render({
      view: 'graph',
      reads: [
        ok(
          orchestrationRunFixture({
            orchestration: idleOrchestrationFixture(),
            steps: [],
            startedAt: null,
            updatedAt: null,
          }),
        ),
      ],
    });
    expect(never.fixture.componentInstance.view().graphRun()).toMatchObject({
      phase: 'never',
      waitsForOwner: false,
    });
  });

  it('leaves the loading state to the graph’s own skeleton', async () => {
    const view = await render({ reads: [], view: 'graph' });
    expect(view.has('run-loading')).toBe(false);
    expect(view.has('projected-graph')).toBe(true);
  });

  it('#1559: while the account’s work is stopped, says the run waits for the resume and not that a step runs', async () => {
    const view = await render({ reads: [ok(orchestrationRunFixture())] });
    expect(view.has('run-now')).toBe(true);
    vi.spyOn(TestBed.inject(ProjectsStore), 'bySlug').mockReturnValue({ accountId: 'north' } as ProjectDto);
    TestBed.inject(AccountStopsStore).memberships.set([
      { id: 'north', slug: 'north', name: 'Север', role: 'owner', stoppedAt: '2026-12-25T11:05:00.000Z' },
    ]);
    await view.settle();
    expect(view.text('run-stopped')).toContain('прогон продолжится после возобновления');
    expect(view.has('run-now')).toBe(false);
  });

  describe('while the account’s work is stopped (#1700)', () => {
    const setStopped = (stoppedAt: string | null): void =>
      TestBed.inject(AccountStopsStore).memberships.set([
        { id: 'north', slug: 'north', name: 'Север', role: 'owner', stoppedAt },
      ]);
    const stop = (): void => {
      vi.spyOn(TestBed.inject(ProjectsStore), 'bySlug').mockReturnValue({ accountId: 'north' } as ProjectDto);
      setStopped('2026-12-25T11:05:00.000Z');
    };
    const firstStepQueued = (): OrchestrationRunDto => {
      const run = orchestrationRunFixture();
      const [step] = run.steps;
      if (step === undefined) throw new Error('the fixture has a step');
      const first = { ...step, n: 1, job: { ...step.job, state: 'queued' as const }, children: [] };
      return {
        ...run,
        orchestration: { ...run.orchestration, steps: 1, liveStepId: first.job.id },
        steps: [first],
      };
    };

    it('the header names no step as running and nothing moves; after the resume it says so again', async () => {
      const view = await render({ reads: [ok(orchestrationRunFixture())], view: 'graph' });
      expect(view.text('run-chip')).toContain('Идёт · шаг');
      expect(view.text('run-started')).toContain('идёт');
      stop();
      await view.settle();
      expect(view.text('run-chip')).toContain('Ждёт возобновления · шаг');
      expect(view.root.querySelector('[data-testid="run-chip"] tc-live-dot')).toBeNull();
      expect(view.root.textContent).not.toMatch(/идёт/i);
      const runView = view.fixture.debugElement.children[0]?.componentInstance as RunView;
      expect(runView.graphRun()?.phase).toBe('paused');
      expect(runView.runningSince()).toBeNull();
      setStopped(null);
      await view.settle();
      expect(view.text('run-chip')).toContain('Идёт · шаг');
      expect(runView.graphRun()?.phase).toBe('running');
    });

    it('reads the run at the stop and at the resume, not at the next poll', async () => {
      const view = await render({ reads: [ok(orchestrationRunFixture())] });
      const before = view.api.getRun.mock.calls.length;
      stop();
      await view.settle();
      expect(view.api.getRun).toHaveBeenCalledTimes(before + 1);
      setStopped(null);
      await view.settle();
      expect(view.api.getRun).toHaveBeenCalledTimes(before + 2);
    });

    it('a refused «Продолжить» has the stop read at once, so the banner follows', async () => {
      const run = orchestrationRunFixture();
      const waiting = {
        ...run,
        orchestration: {
          ...run.orchestration,
          state: 'waiting-owner' as const,
          waitReason: 'step-cancelled' as const,
          liveStepId: null,
        },
      };
      const view = await render({ reads: [ok(waiting)] });
      Object.assign(view.api, {
        continue: vi.fn(async () => ({ ok: false, failure: { kind: 'account-stopped', slug: null } })),
      });
      const refresh = vi.spyOn(TestBed.inject(AccountStopsStore), 'refresh').mockResolvedValue();
      const button = view.root.querySelector<HTMLButtonElement>('[data-testid="orchestration-continue"]');
      button?.click();
      await view.settle();
      expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('promises no first step when the runner is back', async () => {
      const view = await render({ reads: [ok(firstStepQueued())], availability: 'offline' });
      expect(view.has('run-starting-offline')).toBe(true);
      stop();
      await view.settle();
      expect(view.has('run-starting-offline')).toBe(false);
    });
  });
});
