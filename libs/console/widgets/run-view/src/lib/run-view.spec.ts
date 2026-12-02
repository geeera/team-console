import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { JobsStore } from '@console/entities/job';
import {
  idleOrchestrationFixture,
  OrchestrationApi,
  OrchestrationRunStore,
  orchestrationRunFixture,
  runJobFixture,
  runningOrchestrationFixture,
  runStepFixture,
  type OrchestrationResult,
} from '@console/entities/orchestration';
import { TeamStatusStore } from '@console/entities/team-run';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { JobEventDto, OrchestrationRunDto, RunnerAvailability, TeamState } from '@shared/contracts';
import { pullRequestUrlOf } from './run-child';
import { isLongSummary } from './run-summary';
import { RunView } from './run-view';

type Answer = OrchestrationResult<OrchestrationRunDto>;

@Component({
  imports: [RunView],
  template: `<tc-run-view slug="team-console" projectName="team-console" repo="geeera/team-console" />`,
})
class Host {}

const ULID = (n: number): string => `01M6YSNJ0000000000000C${String(n).padStart(4, '0')}`;
const NOW = new Date('2026-12-02T15:00:00.000Z');

interface Setup {
  readonly reads: Answer[];
  readonly canRunNow?: boolean;
  readonly availability?: RunnerAvailability | null;
  readonly teamState?: TeamState;
  readonly events?: ReadonlyMap<string, readonly JobEventDto[]>;
}

async function render(options: Setup) {
  const reads = [...options.reads];
  const last = reads.at(-1);
  const api = {
    getRun: vi.fn(async () => reads.shift() ?? last),
    get: vi.fn(async () => ({
      ok: true,
      value: (last?.ok === true ? last.value.orchestration : null) ?? idleOrchestrationFixture(),
    })),
    start: vi.fn(),
    stop: vi.fn(),
  };
  const jobs = {
    watch: () => () => undefined,
    refresh: vi.fn(async () => undefined),
    status: signal('ready'),
    canRunNow: signal(options.canRunNow ?? true),
    availability: signal(options.availability ?? 'ready'),
    eventsOf: (id: string) => options.events?.get(id) ?? [],
  };
  TestBed.configureTestingModule({
    imports: [Host],
    providers: [
      provideConsoleI18n(),
      provideRouter([]),
      { provide: OrchestrationApi, useValue: api },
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
  return { fixture, root, api, text, has, settle, store };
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
    expect(view.root.querySelector('h1')?.textContent).toContain('Прогон команды');
    expect(view.text('orchestration-action')).toContain('Запустить команду');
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
  it('builds a PR link only for a GitHub repository name and a positive number', () => {
    expect(pullRequestUrlOf('geeera/team-console', 4)).toBe('https://github.com/geeera/team-console/pull/4');
    expect(pullRequestUrlOf('evil.com/x?y', 4)).toBeNull();
    expect(pullRequestUrlOf('a/b', 0)).toBeNull();
    expect(pullRequestUrlOf('../x', 4)).toBeNull();
    expect(pullRequestUrlOf('a/.', 4)).toBeNull();
    expect(pullRequestUrlOf(null, 4)).toBeNull();
  });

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
