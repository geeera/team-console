import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  OrchestrationApi,
  orchestrationRunFixture,
  runJobFixture,
  runningOrchestrationFixture,
  runStepFixture,
  type OrchestrationResult,
} from '@console/entities/orchestration';
import { NetworkStatus } from '@console/shared/api';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { OrchestrationRunDto } from '@shared/contracts';
import { ChatRailWork } from './chat-rail-work';

type Answer = OrchestrationResult<OrchestrationRunDto>;

@Component({
  imports: [ChatRailWork],
  template: `<tc-chat-rail-work [slug]="slug()" />`,
})
class Host {
  readonly slug = signal('team-console');
}

const working = (): OrchestrationRunDto =>
  orchestrationRunFixture({
    orchestration: runningOrchestrationFixture({
      liveStepId: null,
      children: { queued: 1, running: 1, finished: 2, failed: 0 },
    }),
    steps: [
      runStepFixture({
        children: [
          {
            job: runJobFixture({ id: 'job-1', kind: 'task', role: 'dev', state: 'running', items: [412] }),
            prNumber: 455,
          },
          {
            job: runJobFixture({
              id: 'job-2',
              kind: 'task',
              role: 'dev-light',
              state: 'queued',
              items: [415],
            }),
            prNumber: null,
          },
          {
            job: runJobFixture({ id: 'job-3', kind: 'task', role: 'dev', state: 'finished', items: [410] }),
            prNumber: 450,
          },
        ],
      }),
    ],
  });

describe('ChatRailWork (#1643)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function render(reads: Answer[]) {
    const queue = [...reads];
    const last = queue.at(-1);
    const api = {
      getRun: vi.fn(async () => queue.shift() ?? last ?? new Promise<Answer>(() => undefined)),
    };
    const online = signal(true);
    TestBed.configureTestingModule({
      imports: [Host],
      providers: [
        provideConsoleI18n(),
        provideRouter([]),
        { provide: OrchestrationApi, useValue: api },
        { provide: NetworkStatus, useValue: { online } },
      ],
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
      fixture.detectChanges();
    };
    fixture.detectChanges();
    await settle();
    const text = (testId: string): string =>
      root.querySelector(`[data-testid="${testId}"]`)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    return { fixture, root, api, online, settle, text };
  }

  it('says what the team does and lists its live tasks, each a link to its task screen, with the board link', async () => {
    const { root, text } = await render([{ ok: true, value: working() }]);

    expect(text('chat-rail-work-line')).toBe('Разработчики работают: в работе 1, в очереди 1, готово 2.');
    const rows = root.querySelectorAll('[data-testid="chat-rail-job"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent?.replace(/\s+/g, ' ')).toContain('Задача #412');
    expect(rows[0]?.textContent?.replace(/\s+/g, ' ')).toContain('Разработчик · Выполняется · PR #455');
    expect(rows[0]?.querySelector('a')?.getAttribute('href')).toBe('/p/team-console/t/412');
    expect(rows[1]?.textContent?.replace(/\s+/g, ' ')).toContain('В очереди');
    expect(root.querySelector('[data-testid="chat-rail-work-board"]')?.getAttribute('href')).toBe(
      '/p/team-console/board',
    );
    expect(root.querySelector('h2')?.textContent).toBe('В работе');
  });

  it('says in one line that nothing is in progress, and still offers the board', async () => {
    const idle = orchestrationRunFixture({
      orchestration: { ...runningOrchestrationFixture(), state: 'idle', liveStepId: null },
      steps: [],
    });
    const { text, root } = await render([{ ok: true, value: idle }]);

    expect(text('chat-rail-work-empty')).toBe('Сейчас ничего не в работе.');
    expect(root.querySelector('[data-testid="chat-rail-job"]')).toBeNull();
    expect(root.querySelector('[data-testid="chat-rail-work-board"]')).not.toBeNull();
  });

  it('shows its own failed state with Retry when the first read fails, and recovers on it', async () => {
    const { root, text, api, settle } = await render([
      { ok: false, failure: { kind: 'error', slug: null } },
      { ok: true, value: working() },
    ]);

    expect(text('chat-rail-work-error')).toContain('Не удалось узнать, что в работе.');
    root.querySelector<HTMLButtonElement>('[data-testid="chat-rail-work-error"] button')?.click();
    await settle();

    expect(api.getRun).toHaveBeenCalledTimes(2);
    expect(root.querySelectorAll('[data-testid="chat-rail-job"]')).toHaveLength(2);
  });

  it('keeps what it showed and adds the offline line when the network goes', async () => {
    const { root, text, online, settle } = await render([{ ok: true, value: working() }]);

    online.set(false);
    await settle();

    expect(root.querySelectorAll('[data-testid="chat-rail-job"]')).toHaveLength(2);
    expect(text('chat-rail-offline')).toBe('Нет сети. Показано то, что загрузилось раньше.');
  });
});
