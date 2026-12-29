import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { chatStatusFixture, type ChatFailure } from '@console/entities/chat';
import { provideConsoleI18n } from '@console/shared/i18n';
import { provideRouter } from '@angular/router';
import type { ChatStatusDto } from '@shared/contracts';
import {
  ChatWakeLine,
  chatResumeHintOf,
  chatWakeViewOf,
  type ChatPauseLine,
  type ChatResumeHint,
  type ChatWakeView,
} from './chat-wake-line';
import type { ChatTurnClock } from './chat-turn';

@Component({
  imports: [ChatWakeLine],
  template: `<tc-chat-wake
    [status]="status()"
    [wakeFailure]="failure()"
    [isWaking]="isWaking()"
    [pause]="pause()"
    [resumeHint]="hint()"
    [clock]="clock()"
    [canManage]="canManage()"
    name="Storify"
    slug="storify"
    repo="acme/storify"
    (retry)="retried = retried + 1"
    (resumeRequest)="resumed = resumed + 1"
  />`,
})
class Host {
  readonly status = signal<ChatStatusDto | null>(null);
  readonly failure = signal<ChatFailure | null>(null);
  readonly isWaking = signal(false);
  readonly pause = signal<ChatPauseLine | null>(null);
  readonly hint = signal<ChatResumeHint>('none');
  readonly clock = signal<ChatTurnClock | null>(null);
  readonly canManage = signal(false);
  retried = 0;
  resumed = 0;
}

const failure = (kind: ChatFailure['kind']): ChatFailure => ({
  kind,
  slug: null,
  field: null,
  retryAfterSeconds: null,
});

describe('chatWakeViewOf', () => {
  it.each<[string, Partial<ChatStatusDto>, ChatWakeView]>([
    ['idle', { wake: 'idle' }, 'none'],
    ['running', { wake: 'running', pending: 1 }, 'typing'],
    [
      'queued while all work is stopped, whatever else holds it',
      { wake: 'queued', pending: 1, accountStopped: true, pausedBy: 'owner' },
      'account-stopped',
    ],
    ['queued with a runner ready', { wake: 'queued', pending: 1 }, 'queued'],
    [
      'queued with the runner offline',
      { wake: 'queued', pending: 1, runnerAvailability: 'offline' },
      'runner-offline',
    ],
    [
      'queued with the runner paused',
      { wake: 'queued', pending: 1, runnerAvailability: 'paused' },
      'runner-paused',
    ],
    ['queued with no runner', { wake: 'queued', pending: 1, runnerAvailability: 'none' }, 'runner-none'],
    [
      'queued, team paused by the owner',
      { wake: 'queued', pending: 1, runnerAvailability: 'team-paused', pausedBy: 'owner' },
      'team-paused',
    ],
    [
      'queued, paused by the budget',
      { wake: 'queued', pending: 1, runnerAvailability: 'team-paused', pausedBy: 'system:budget' },
      'budget',
    ],
    [
      'failed, and the streak paused the team',
      { wake: 'failed', pending: 1, pausedBy: 'system:failure-streak' },
      'failure-streak',
    ],
    [
      'refused by the runner',
      { wake: 'failed', pending: 1, failure: 'repository-changed' },
      'launch-refused',
    ],
    [
      'queued, paused by a failure streak',
      { wake: 'queued', pending: 1, runnerAvailability: 'team-paused', pausedBy: 'system:failure-streak' },
      'failure-streak',
    ],
    ['failed', { wake: 'failed', pending: 1 }, 'no-answer'],
    ['stale after the wake', { wake: 'stale', pending: 1 }, 'no-answer'],
    ['stalled in the queue with a runner ready', { wake: 'stalled', pending: 1 }, 'no-answer'],
    ['the PM switched off', { wake: 'role-disabled', pending: 1 }, 'role-disabled'],
  ])('maps %s', (_, status, view) => {
    expect(chatWakeViewOf(chatStatusFixture(status), null, false)).toBe(view);
  });

  it('says nothing for a stale status being woken right now, and no-answer once the wake was refused', () => {
    const stale = chatStatusFixture({ wake: 'stale', pending: 1 });
    expect(chatWakeViewOf(stale, null, true)).toBe('none');
    expect(chatWakeViewOf(stale, failure('rate-limited'), false)).toBe('wake-failed');
    expect(chatWakeViewOf(stale, failure('role-disabled'), false)).toBe('no-answer');
    expect(chatWakeViewOf(chatStatusFixture({ wake: 'queued' }), failure('role-disabled'), false)).toBe(
      'role-disabled',
    );
    expect(chatWakeViewOf(null, null, false)).toBe('none');
  });
});

describe('ChatWakeLine', () => {
  function render(change: (host: Host) => void): { root: HTMLElement; host: Host; detect: () => void } {
    TestBed.configureTestingModule({ imports: [Host], providers: [provideConsoleI18n(), provideRouter([])] });
    const fixture = TestBed.createComponent(Host);
    change(fixture.componentInstance);
    fixture.detectChanges();
    return {
      root: fixture.nativeElement as HTMLElement,
      host: fixture.componentInstance,
      detect: () => fixture.detectChanges(),
    };
  }

  const line = (root: HTMLElement) => root.querySelector('tc-chat-wake') as HTMLElement;

  it("says until when the owner's runners are paused, with the board's copy", () => {
    const { root } = render((host) => {
      host.status.set(chatStatusFixture({ wake: 'queued', pending: 1, runnerAvailability: 'paused' }));
      host.pause.set({ reason: 'usage-limit', time: '14:30' });
    });
    expect(line(root).textContent).toContain('Раннер на паузе до 14:30 — лимит использования.');
    expect(line(root).textContent).toContain('До этого времени задача подождёт в очереди.');
  });

  it.each<[Partial<ChatStatusDto>, string, string]>([
    [{ wake: 'running', pending: 1 }, 'typing', 'PM читает проект и пишет ответ'],
    [
      { wake: 'queued', pending: 1 },
      'queued',
      'В очереди: раннер возьмёт сообщение, как только освободится.',
    ],
    [{ wake: 'queued', pending: 1, runnerAvailability: 'offline' }, 'runner-offline', 'Раннер не в сети.'],
    [
      { wake: 'queued', pending: 1, runnerAvailability: 'paused' },
      'runner-paused',
      'Раннер на паузе. Задачи начнутся, когда пауза закончится.',
    ],
    [{ wake: 'stalled', pending: 1 }, 'no-answer', 'PM не ответил. Сообщение сохранено — повторите.'],
    [
      { wake: 'queued', pending: 1, runnerAvailability: 'none' },
      'runner-none',
      'Нет раннера для этого проекта',
    ],
    [
      { wake: 'queued', pending: 1, runnerAvailability: 'team-paused', pausedBy: 'owner' },
      'team-paused',
      'Storify на паузе. Команда не работает, сообщения подождут.',
    ],
    [
      { wake: 'queued', pending: 1, runnerAvailability: 'team-paused', pausedBy: 'system:budget' },
      'budget',
      'Storify: бюджет месяца исчерпан.',
    ],
    [
      { wake: 'queued', pending: 1, runnerAvailability: 'team-paused', pausedBy: 'system:failure-streak' },
      'failure-streak',
      'Команда остановилась сама после 3 неудачных запусков подряд.',
    ],
    [{ wake: 'failed', pending: 1 }, 'no-answer', 'PM не ответил. Сообщение сохранено — повторите.'],
    [
      { wake: 'failed', failure: 'console-blocked', pending: 1 },
      'console-blocked',
      'вместо консоли его запросы попали на страницу входа',
    ],
    [{ wake: 'failed', failure: null, pending: 1 }, 'no-answer', 'PM не ответил.'],
    [{ wake: 'failed', failure: 'a-newer-cause', pending: 1 }, 'no-answer', 'PM не ответил.'],
    [{ wake: 'role-disabled', pending: 1 }, 'role-disabled', 'Выключена: задачи для неё не создаются.'],
  ])('renders %j as %s', (status, view, copy) => {
    const { root } = render((host) => host.status.set(chatStatusFixture(status)));
    expect(line(root).getAttribute('data-wake')).toBe(view);
    expect(line(root).textContent).toContain(copy);
    // Only real work breathes: the dot belongs to the typing line alone, and no line spins (#1644).
    expect(line(root).querySelector('tc-live-dot') !== null).toBe(view === 'typing');
    expect(line(root).querySelector('tc-spinner')).toBeNull();
    // The thread says each change once; the line itself is never a live region.
    expect(line(root).querySelector('[role="status"], [aria-live]')).toBeNull();
  });

  describe('the turn: queued, then working with the seconds (#1644)', () => {
    afterEach(() => vi.useRealTimers());

    it('keeps one line while queued turns into working; only its words and mark change', () => {
      const { root, host, detect } = render((h) =>
        h.status.set(chatStatusFixture({ wake: 'queued', pending: 1 })),
      );
      const queued = root.querySelector('[data-testid="chat-turn"]');
      expect(queued?.getAttribute('data-turn')).toBe('queued');
      expect(queued?.querySelector('tc-icon')).not.toBeNull();

      host.status.set(chatStatusFixture({ wake: 'running', pending: 1 }));
      detect();
      const working = root.querySelector('[data-testid="chat-turn"]');
      expect(working).toBe(queued);
      expect(working?.getAttribute('data-turn')).toBe('typing');
      expect(working?.querySelector('tc-live-dot')).not.toBeNull();
      expect(working?.querySelector('[data-testid="chat-typing"]')?.classList).toContain('m-swap');
    });

    it('counts the seconds of a turn it saw start, every second, without reading them out', () => {
      vi.useFakeTimers({ now: 1_000_000 });
      const { root, host, detect } = render((h) => {
        h.status.set(chatStatusFixture({ wake: 'running', pending: 1 }));
        h.clock.set({ jobId: 'j', runningSince: 1_000_000, sawStart: true, seenAt: 0 });
      });
      const elapsed = (): string =>
        root.querySelector('[data-testid="chat-elapsed"]')?.textContent?.trim() ?? '';
      expect(elapsed()).toBe('0 с');
      vi.advanceTimersByTime(12_000);
      detect();
      expect(elapsed()).toBe('12 с');
      vi.advanceTimersByTime(53_000);
      detect();
      expect(elapsed()).toBe('1 мин 5 с');
      expect(
        root.querySelector('[data-testid="chat-elapsed"]')?.closest('[aria-live], [role="status"]'),
      ).toBeNull();

      host.status.set(chatStatusFixture({ wake: 'idle' }));
      detect();
      expect(root.querySelector('[data-testid="chat-elapsed"]')).toBeNull();
      // The ticker stopped with the turn: nothing is left running.
      expect(vi.getTimerCount()).toBe(0);
    });

    it('says «at least» for a turn already running when this page first saw it (a reload)', () => {
      vi.useFakeTimers({ now: 2_000_000 });
      const { root } = render((h) => {
        h.status.set(chatStatusFixture({ wake: 'running', pending: 1 }));
        h.clock.set({ jobId: 'j', runningSince: 1_993_000, sawStart: false, seenAt: 0 });
      });
      const elapsed = root.querySelector('[data-testid="chat-elapsed"]');
      expect(elapsed?.textContent?.trim()).toBe('не меньше 7 с');
      expect(elapsed?.getAttribute('data-at-least')).toBe('true');
    });

    it('shows no seconds while queued, or without a start', () => {
      const { root, host, detect } = render((h) =>
        h.status.set(chatStatusFixture({ wake: 'queued', pending: 1 })),
      );
      host.clock.set({ jobId: 'j', runningSince: null, sawStart: true, seenAt: 0 });
      detect();
      expect(root.querySelector('[data-testid="chat-elapsed"]')).toBeNull();
      host.status.set(chatStatusFixture({ wake: 'running', pending: 1 }));
      host.clock.set(null);
      detect();
      expect(root.querySelector('[data-testid="chat-elapsed"]')).toBeNull();
    });
  });

  it('is empty while nothing waits', () => {
    const { root } = render((host) => host.status.set(chatStatusFixture()));
    expect(line(root).getAttribute('data-wake')).toBe('none');
    expect(line(root).textContent?.trim()).toBe('');
  });

  it.each([null, 'console-blocked' as const])(
    'offers Retry on a failed turn (%s), and names a refused wake',
    (reason) => {
      const { root, host, detect } = render((h) =>
        h.status.set(chatStatusFixture({ wake: 'failed', failure: reason, pending: 1 })),
      );
      const retry = root.querySelector('[data-testid="chat-wake-retry"]') as HTMLButtonElement;
      // The line says what failed, with «Повторить»; it fades in like any other line and never shakes (#1644).
      expect(retry.textContent?.trim()).toBe('Повторить');
      expect(retry.closest('.wake__line')?.classList).toContain('m-swap');
      retry.click();
      expect(host.retried).toBe(1);

      host.failure.set(failure('rate-limited'));
      detect();
      expect(line(root).getAttribute('data-wake')).toBe('wake-failed');
      expect(line(root).textContent).toContain('Слишком много запросов');
    },
  );

  it('points the owner to Settings › Runners when none serves the project', () => {
    const { root } = render((host) =>
      host.status.set(chatStatusFixture({ wake: 'queued', pending: 1, runnerAvailability: 'none' })),
    );
    expect(root.querySelector('a')?.getAttribute('href')).toBe('/settings/runners');
    expect(line(root).textContent).toContain('Storify');
  });
});

describe('chatResumeHintOf', () => {
  const paused = chatStatusFixture({ wake: 'queued', pending: 1, pausedBy: 'system:failure-streak' });

  it('offers the word on the console tracker, the Actions panel on GitHub Issues, nothing to a member', () => {
    expect(chatResumeHintOf(true, true, paused)).toBe('word');
    // There the chat refuses the word (`not-console-tracker`), so the line never names it.
    expect(chatResumeHintOf(true, false, paused)).toBe('actions');
    expect(chatResumeHintOf(false, true, paused)).toBe('none');
    expect(chatResumeHintOf(true, true, null)).toBe('none');
  });

  it('promises nothing while the account is stopped', () => {
    expect(chatResumeHintOf(true, true, { ...paused, accountStopped: true })).toBe('none');
    expect(chatResumeHintOf(true, false, { ...paused, accountStopped: true })).toBe('none');
  });
});

describe('ChatWakeLine’s paused lines', () => {
  let host: Host;
  const resumed = () => host.resumed;
  function render(status: Partial<ChatStatusDto>, hint: ChatResumeHint, canManage = false): HTMLElement {
    TestBed.configureTestingModule({ imports: [Host], providers: [provideConsoleI18n(), provideRouter([])] });
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.status.set(chatStatusFixture({ wake: 'queued', pending: 1, ...status }));
    host = fixture.componentInstance;
    host.canManage.set(canManage);
    fixture.componentInstance.hint.set(hint);
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).querySelector('tc-chat-wake') as HTMLElement;
  }
  /** Each part of a line is its own flex item, so the parts are joined as a reader sees them. */
  const text = (el: HTMLElement) =>
    [...(el.firstElementChild?.childNodes ?? [])]
      .filter((node) => node.nodeType !== Node.COMMENT_NODE)
      .map((node) => node.textContent?.replace(/\s+/g, ' ').trim() ?? '')
      .filter((part) => part !== '')
      .join(' ');

  const streak: Partial<ChatStatusDto> = {
    pausedBy: 'system:failure-streak',
    pauseCause: { kind: 'chat', failure: null },
  };
  const resumeButton = (line: HTMLElement) =>
    line.querySelector<HTMLButtonElement>('[data-testid="chat-resume"]');

  it('names the team’s own stop, what failed last, and gives the owner «Возобновить»', () => {
    const line = render(streak, 'word', true);
    expect(text(line)).toBe(
      'Storify на паузе. Команда остановилась сама после 3 неудачных запусков подряд. Последним не удалось задание «Чат с PM». Возобновить',
    );
    resumeButton(line)?.click();
    expect(resumed()).toBe(1);
  });

  it('says why the runner refused the last job, when it did', () => {
    const line = render(
      { ...streak, pauseCause: { kind: 'slot-dev', failure: 'credential-missing' } },
      'word',
      true,
    );
    expect(text(line)).toContain('Последним не удалось задание «Слот разработки».');
    expect(text(line)).toContain('он не смог войти в Claude');
  });

  it('gives a member the cause and no button', () => {
    const member = render(streak, 'none');
    expect(text(member)).toContain('Последним не удалось задание «Чат с PM».');
    expect(resumeButton(member)).toBeNull();
  });

  it('gives no button while the whole account is stopped', () => {
    expect(resumeButton(render({ ...streak, accountStopped: true }, 'none', true))).toBeNull();
  });

  it('reads the pause without a cause from an older API', () => {
    expect(text(render({ pausedBy: 'system:failure-streak' }, 'none'))).toBe(
      'Storify на паузе. Команда остановилась сама после 3 неудачных запусков подряд.',
    );
  });

  it('adds the word to the owner’s own pause', () => {
    expect(text(render({ pausedBy: 'owner' }, 'word'))).toContain('Чтобы возобновить, напишите «продолжай».');
  });

  it('adds nothing to a budget stop', () => {
    expect(text(render({ pausedBy: 'system:budget' }, 'word'))).not.toContain('продолжай');
  });

  describe('a job the runner would not start (#1612)', () => {
    const refused = (failure: string, canManage = true) =>
      render({ wake: 'failed', failure }, 'none', canManage);

    it.each<[string, string, string]>([
      ['repository-not-configured', 'не знает, где лежит код проекта', 'нажмите «Проверить снова»'],
      ['repository-changed', 'не принимал этот репозиторий', 'выполните команду на компьютере раннера'],
      ['repository-owner-changed', 'не принимал этот репозиторий', 'проверьте, кто менял проект'],
      [
        'repository-no-access',
        'не может прочитать репозиторий',
        'дайте пользователю раннера доступ на чтение',
      ],
      ['project-not-allowed', 'этот проект не разрешён', 'Разрешите проект'],
      ['credential-missing', 'не смог войти в Claude', 'Проверьте вход в Claude'],
      ['git-too-old', 'не подходит версия', 'Обновите их'],
      ['plugin-missing', 'нет плагина команды', '/adopt для существующего кода'],
      ['plugin-too-old', 'плагин команды в проекте устарел', 'Выполните команду в папке проекта'],
      ['git-config-refused', 'код «git-config-refused»', 'проверьте раннер'],
    ])(
      '%s: says what is wrong and what to do, and starts the message again once fixed',
      (failure, wrong, remedy) => {
        const line = refused(failure);
        expect(text(line)).toContain(wrong);
        expect(text(line)).toContain(remedy);
        expect(text(line)).toContain('Ваше сообщение сохранено.');
        expect(line.querySelector('[data-testid="chat-wake-retry"]')).toBeNull();
        const again = line.querySelector<HTMLButtonElement>('[data-testid="chat-refusal-retry"]');
        expect(again?.textContent?.trim()).toBe('Исправлено, повторить');
        again?.click();
        expect(host.retried).toBe(1);
      },
    );

    it('offers no new start to a member, nor while all work is stopped (#1559)', () => {
      const again = '[data-testid="chat-refusal-retry"]';
      expect(refused('repository-changed', false).querySelector(again)).toBeNull();
      TestBed.resetTestingModule();
      const stopped = render(
        { wake: 'failed', failure: 'repository-changed', accountStopped: true },
        'none',
        true,
      );
      expect(text(stopped)).toContain('Ваше сообщение сохранено.');
      expect(stopped.querySelector(again)).toBeNull();
    });

    it.each(['mac', 'linux'] as const)(
      'shows only the command of the computer that refused: %s',
      (refusedOn) => {
        const line = render({ wake: 'failed', failure: 'repository-changed', refusedOn }, 'none', true);
        const codes = [...line.querySelectorAll('[data-testid="copy-code-text"]')].map(
          (code) => code.textContent,
        );
        expect(codes).toHaveLength(1);
        expect(codes[0]?.includes('podman')).toBe(refusedOn === 'linux');
      },
    );

    it('gives the owner the command that updates an old plugin, and a member none', () => {
      const code = '[data-testid="copy-code-text"]';
      expect(refused('plugin-too-old').querySelector(code)?.textContent).toBe(
        'python3 .claude/product-team/scripts/vendor self-update',
      );
      TestBed.resetTestingModule();
      expect(refused('plugin-too-old', false).querySelector(code)).toBeNull();
    });

    it('gives the owner the exact command for a refused repository, and a member none', () => {
      const codes = (line: HTMLElement) =>
        [...line.querySelectorAll('[data-testid="copy-code-text"]')].map((code) => code.textContent);
      const commands = codes(refused('repository-changed'));
      expect(commands).toHaveLength(2);
      for (const command of commands) {
        expect(command).toMatch(/^sudo .* repository accept storify acme\/storify$/);
      }
    });

    it('sends the owner to the project’s settings when the runner has no address', () => {
      const link = refused('repository-not-configured').querySelector('a');
      expect(link?.getAttribute('href')).toBe('/settings/projects/storify');
      expect(link?.textContent?.trim()).toBe('Открыть настройку проекта');
    });

    it.each(['repository-changed', 'plugin-too-old', 'repository-not-configured'])(
      'tells a member who can fix it, and asks nothing of them: %s',
      (failure) => {
        const line = refused(failure, false);
        expect(text(line)).toBe(
          'Раннер не запустил задание из-за настроек. Исправить это может владелец проекта.',
        );
        expect(line.querySelector('tc-accept-repository, a, button')).toBeNull();
      },
    );

    it('keeps Retry for a failure a second try may fix', () => {
      const line = refused('runner-error');
      expect(line.querySelector('[data-testid="chat-wake-retry"]')).not.toBeNull();
    });
  });
});
