import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  idleOrchestrationFixture,
  OrchestrationApi,
  runningOrchestrationFixture,
  type OrchestrationFailureKind,
  type OrchestrationResult,
} from '@console/entities/orchestration';
import { provideConsoleI18n } from '@console/shared/i18n';
import { ConfirmFailure, Sheet, type ConfirmOptions } from '@console/shared/ui';
import type { OrchestrationDto, RunnerAvailability, StopMode } from '@shared/contracts';
import { of } from 'rxjs';
import { OrchestrationControls } from './orchestration-controls';

type Answer = OrchestrationResult<OrchestrationDto>;

const ok = (value: OrchestrationDto): Answer => ({ ok: true, value });
const refused = (kind: OrchestrationFailureKind, slug: string | null = null): Answer => ({
  ok: false,
  failure: { kind, slug },
});

@Component({
  imports: [OrchestrationControls],
  template: `<tc-orchestration-controls
    [slug]="'team-console'"
    [headless]="headless()"
    [availability]="availability()"
    [offReason]="off()"
    (refusedByStop)="refused = refused + 1"
    (changed)="changes.push($event)"
  />`,
})
class Host {
  readonly availability = signal<RunnerAvailability | null>('ready');
  readonly headless = signal(false);
  readonly off = signal<string | null>(null);
  refused = 0;
  readonly changes: OrchestrationDto[] = [];
}

describe('OrchestrationControls (#1042)', () => {
  async function setup(first: Answer, options: { cancel?: boolean; choice?: StopMode } = {}) {
    const reads: Answer[] = [first];
    const starts: Answer[] = [];
    const stops: Answer[] = [];
    const confirms: ConfirmOptions[] = [];
    const failures: string[] = [];
    const api = {
      get: vi.fn(async () => reads.shift() ?? first),
      start: vi.fn(async () => starts.shift() ?? ok(runningOrchestrationFixture())),
      stop: vi.fn(async () => stops.shift() ?? ok(idleOrchestrationFixture())),
    };
    // Like the real dialog: a ConfirmFailure keeps it open with the message, then the owner cancels.
    const opened: unknown[] = [];
    const sheet = {
      // The stop sheet (#1035): closes with the owner's choice, or nothing when `choice` is unset.
      open: vi.fn((content: unknown, sheetOptions: unknown) => {
        opened.push(sheetOptions);
        return { closed: of(options.choice) };
      }),
      confirm: vi.fn(async (confirm: ConfirmOptions) => {
        confirms.push(confirm);
        if (options.cancel === true) {
          return false;
        }
        try {
          await confirm.action?.('');
          return true;
        } catch (error: unknown) {
          if (!(error instanceof ConfirmFailure)) {
            throw error;
          }
          failures.push(error.message);
          return false;
        }
      }),
    };
    TestBed.configureTestingModule({
      imports: [Host],
      providers: [
        provideConsoleI18n(),
        provideRouter([]),
        { provide: OrchestrationApi, useValue: api },
        { provide: Sheet, useValue: sheet },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(Host);
    const root = fixture.nativeElement as HTMLElement;
    const settle = async (): Promise<void> => {
      for (let index = 0; index < 5; index += 1) {
        await new Promise((done) => setTimeout(done, 0));
      }
      await fixture.whenStable();
    };
    await settle();
    const button = (): HTMLButtonElement =>
      root.querySelector('[data-testid="orchestration-action"]') as HTMLButtonElement;
    const text = (testId: string): string =>
      root.querySelector(`[data-testid="${testId}"]`)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    const press = async (): Promise<void> => {
      button().click();
      await settle();
    };
    return {
      fixture,
      root,
      api,
      sheet,
      confirms,
      opened,
      failures,
      starts,
      stops,
      reads,
      button,
      text,
      press,
      settle,
    };
  }

  it('offers «Запустить команду» with no run; Start queues a step, says so and tells the host', async () => {
    const view = await setup(ok(idleOrchestrationFixture()));
    expect(view.button().dataset['action']).toBe('start');
    expect(view.button().textContent).toContain('Запустить команду');
    expect(view.text('orchestration-state')).toBe(
      'Команда сейчас не работает. После запуска она по шагам берёт одобренные задачи.',
    );

    await view.press();
    expect(view.api.start).toHaveBeenCalledWith('team-console');
    expect(view.text('orchestration-outcome')).toBe('Команда запущена: первый шаг в очереди.');
    expect(view.fixture.componentInstance.changes).toEqual([runningOrchestrationFixture()]);
    // The same button, now Stop: focus never falls off a removed element.
    expect(view.button().dataset['action']).toBe('stop');
    expect(view.text('orchestration-state')).toBe('Команда работает: шаг 1 из 20.');
  });

  it('says the step waits when the runner is away', async () => {
    const view = await setup(ok(idleOrchestrationFixture()));
    view.fixture.componentInstance.availability.set('offline');
    await view.settle();
    await view.press();
    expect(view.text('orchestration-outcome')).toBe(
      'Команда запущена: первый шаг начнётся, когда раннер вернётся.',
    );
  });

  it.each<[string, Answer, string, string]>([
    [
      'orchestration-active',
      refused('active', 'orchestration-active'),
      'neutral',
      'Команда уже работает. Чтобы начать заново, сначала остановите её.',
    ],
    [
      'run-paused',
      refused('paused', 'run-paused'),
      'danger',
      'Разработка на паузе. Снимите паузу, затем запустите команду.',
    ],
    [
      'job-exists',
      refused('exists', 'job-exists'),
      'danger',
      'Сейчас выполняется другая задача оркестратора, например слот, запущенный кнопкой «Запустить». Дождитесь её окончания.',
    ],
    [
      'no network',
      refused('offline'),
      'danger',
      'Нет сети. Ничего не изменилось — попробуйте, когда связь вернётся.',
    ],
    ['another slug', refused('error', 'something-new'), 'danger', 'Что-то пошло не так. Попробуйте ещё раз.'],
  ])('words a refused Start (%s) by its slug', async (_name, answer, tone, line) => {
    const view = await setup(ok(idleOrchestrationFixture()));
    view.starts.push(answer);
    await view.press();
    const outcome = view.root.querySelector('[data-testid="orchestration-outcome"] span') as HTMLElement;
    expect(outcome.dataset['tone']).toBe(tone);
    expect(outcome.textContent?.trim()).toBe(line);
    expect(view.fixture.componentInstance.changes).toEqual([]);
  });

  it('reads the run again after orchestration-active, so Stop shows', async () => {
    const view = await setup(ok(idleOrchestrationFixture()));
    view.starts.push(refused('active', 'orchestration-active'));
    view.reads.push(ok(runningOrchestrationFixture()));
    await view.press();
    expect(view.api.get).toHaveBeenCalledTimes(2);
    expect(view.button().dataset['action']).toBe('stop');
  });

  it('asks how to stop; «Остановить сейчас» stops at once, says so and tells the host', async () => {
    const view = await setup(ok(runningOrchestrationFixture()), { choice: 'now' });
    expect(view.button().dataset['action']).toBe('stop');
    expect(view.button().textContent).toContain('Остановить');

    await view.press();
    expect(view.opened[0]).toMatchObject({ title: 'Остановить команду?', role: 'alertdialog' });
    expect(view.confirms).toEqual([]);
    expect(view.api.stop).toHaveBeenCalledWith('team-console', 'now');
    expect(view.text('orchestration-outcome')).toBe('Команда остановлена, её задачи отменены.');
    expect(view.fixture.componentInstance.changes).toEqual([idleOrchestrationFixture()]);
    expect(view.button().dataset['action']).toBe('start');
  });

  it('«Завершить текущую задачу» stops gracefully: the state says so and the button becomes «Остановить сейчас»', async () => {
    const view = await setup(ok(runningOrchestrationFixture()), { choice: 'graceful' });
    view.stops.push(ok(runningOrchestrationFixture({ state: 'stopping' })));
    await view.press();
    expect(view.api.stop).toHaveBeenCalledWith('team-console', 'graceful');
    expect(view.text('orchestration-state')).toBe('Команда остановится после текущей задачи');
    expect(view.text('orchestration-outcome')).toBe('');
    expect(view.button().dataset['action']).toBe('stop-now');
    expect(view.button().textContent).toContain('Остановить сейчас');
    expect(view.button().getAttribute('aria-disabled')).toBeNull();
  });

  it('says the team stopped when a graceful stop had nothing to finish', async () => {
    const view = await setup(ok(runningOrchestrationFixture()), { choice: 'graceful' });
    await view.press();
    expect(view.text('orchestration-outcome')).toBe('Команда остановлена, её задачи отменены.');
    expect(view.button().dataset['action']).toBe('start');
  });

  it('stops nothing when the owner backs out of the choice', async () => {
    const view = await setup(ok(runningOrchestrationFixture()));
    await view.press();
    expect(view.api.stop).not.toHaveBeenCalled();
    expect(view.text('orchestration-outcome')).toBe('');
    expect(view.button().dataset['action']).toBe('stop');
  });

  it('words a refused stop under the button', async () => {
    const view = await setup(ok(runningOrchestrationFixture()), { choice: 'now' });
    view.stops.push(refused('rate-limited', 'rate-limited'));
    await view.press();
    expect(view.text('orchestration-outcome')).toBe(
      'Слишком много запросов. Подождите минуту и попробуйте снова.',
    );
  });

  it('on orchestration-idle says so neutrally and reads the run again', async () => {
    const view = await setup(ok(runningOrchestrationFixture()), { choice: 'graceful' });
    view.stops.push(refused('idle', 'orchestration-idle'));
    view.reads.push(ok(idleOrchestrationFixture()));
    await view.press();
    expect(view.text('orchestration-outcome')).toBe('Команда уже остановлена — останавливать нечего.');
    expect(view.button().dataset['action']).toBe('start');
  });

  it('while stopping, «Остановить сейчас» asks with the danger confirmation, then hard-cancels', async () => {
    const view = await setup(ok(runningOrchestrationFixture({ state: 'stopping' })));
    await view.press();
    expect(view.opened).toEqual([]);
    expect(view.confirms[0]).toMatchObject({ title: 'Остановить команду?', tone: 'danger' });
    expect(view.api.stop).toHaveBeenCalledWith('team-console');
    expect(view.button().dataset['action']).toBe('start');
  });

  it('keeps the hard-cancel dialog with the reason on a refusal', async () => {
    const view = await setup(ok(runningOrchestrationFixture({ state: 'stopping' })));
    view.stops.push(refused('rate-limited', 'rate-limited'));
    await view.press();
    expect(view.failures).toEqual(['Слишком много запросов. Подождите минуту и попробуйте снова.']);
  });

  it('holds Start with a visible reason when no runner serves the project, and a press does nothing', async () => {
    const view = await setup(ok(idleOrchestrationFixture()));
    view.fixture.componentInstance.availability.set('none');
    await view.settle();
    expect(view.button().getAttribute('aria-disabled')).toBe('true');
    const reason = document.getElementById(view.button().getAttribute('aria-describedby') ?? '');
    expect(reason?.textContent?.trim()).toBe(
      'Запустить команду пока нельзя: ни один раннер не обслуживает этот проект.',
    );
    await view.press();
    expect(view.api.start).not.toHaveBeenCalled();
  });

  it('says the state is unknown after a failed first read, with the reason', async () => {
    const view = await setup(refused('offline'));
    expect(view.text('orchestration-state')).toBe('Не удалось узнать, работает ли команда.');
    expect(view.text('orchestration-outcome')).toBe(
      'Нет сети. Ничего не изменилось — попробуйте, когда связь вернётся.',
    );
    expect(view.button().dataset['action']).toBe('start');
  });

  it('links to the run view, with the step while a run is on, and leaves both out when headless (#1036)', async () => {
    const { fixture, root, settle } = await setup(ok(runningOrchestrationFixture({ steps: 3 })));
    await settle();
    expect(root.querySelector('[data-testid="run-board-line-state"]')?.textContent?.trim()).toBe(
      'Идёт · шаг 3 из 20',
    );
    expect(root.querySelector('[data-testid="run-open"]')?.getAttribute('href')).toBe('/p/team-console/run');
    fixture.componentInstance.headless.set(true);
    await settle();
    expect(root.querySelector('[data-testid="run-board-line"]')).toBeNull();
    expect(root.querySelector('[data-testid="orchestration-state"]')).toBeNull();
    expect(root.querySelector('h4')).toBeNull();
    // #1517 P3-1: no second region named «Команда» inside the run view's own.
    expect(root.querySelector('[data-testid="orchestration"]')?.hasAttribute('aria-label')).toBe(false);
    expect(root.querySelector('[data-testid="orchestration"]')?.hasAttribute('aria-labelledby')).toBe(false);
    expect(root.querySelector('[data-testid="orchestration-action"]')).not.toBeNull();
  });

  it('refused because work is stopped, tells the host; the reason then says it once, and not after a resume (#1559)', async () => {
    const { fixture, press, settle, starts, text } = await setup(ok(idleOrchestrationFixture()));
    const words = 'Работа остановлена. Сначала возобновите её.';
    starts.push(refused('account-stopped'));
    await press();
    expect(text('orchestration-outcome')).toBe(words);
    expect(fixture.componentInstance.refused).toBe(1);

    fixture.componentInstance.off.set('stop.off.owner');
    await settle();
    expect(text('orchestration-reason')).toBe(words);
    expect(text('orchestration-outcome')).toBe('');
    fixture.componentInstance.off.set(null);
    await settle();
    expect(text('orchestration-outcome')).toBe('');
  });
});
