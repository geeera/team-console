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

@Component({
  imports: [ChatWakeLine],
  template: `<tc-chat-wake
    [status]="status()"
    [wakeFailure]="failure()"
    [isWaking]="isWaking()"
    [pause]="pause()"
    [resumeHint]="hint()"
    name="Storify"
    (retry)="retried = retried + 1"
  />`,
})
class Host {
  readonly status = signal<ChatStatusDto | null>(null);
  readonly failure = signal<ChatFailure | null>(null);
  readonly isWaking = signal(false);
  readonly pause = signal<ChatPauseLine | null>(null);
  readonly hint = signal<ChatResumeHint>('none');
  retried = 0;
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
    [{ wake: 'running', pending: 1 }, 'typing', 'PM печатает'],
    [{ wake: 'queued', pending: 1 }, 'queued', 'В очереди'],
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
    // The spinner belongs to the typing line alone.
    expect(line(root).querySelector('tc-spinner') !== null).toBe(view === 'typing');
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
      (root.querySelector('[data-testid="chat-wake-retry"]') as HTMLButtonElement).click();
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
  function render(status: Partial<ChatStatusDto>, hint: ChatResumeHint): HTMLElement {
    TestBed.configureTestingModule({ imports: [Host], providers: [provideConsoleI18n(), provideRouter([])] });
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.status.set(chatStatusFixture({ wake: 'queued', pending: 1, ...status }));
    fixture.componentInstance.hint.set(hint);
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).querySelector('tc-chat-wake') as HTMLElement;
  }
  const text = (el: HTMLElement) => el.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  it('names the team’s own stop and the count, then the word to an owner who may write', () => {
    const line = render({ pausedBy: 'system:failure-streak' }, 'word');
    expect(text(line)).toBe(
      'Storify на паузе. Команда остановилась сама после 3 неудачных запусков подряд. Чтобы продолжить, напишите «продолжай».',
    );
  });

  it('names the cause and the Actions panel on a project still on GitHub Issues, never the word', () => {
    const line = render({ pausedBy: 'system:failure-streak' }, 'actions');
    expect(text(line)).toContain('Команда остановилась сама после 3 неудачных запусков подряд.');
    expect(text(line)).toContain('откройте «Действия» → «Возобновить»');
    expect(text(line)).not.toContain('продолжай');
  });

  it('gives a member the cause alone', () => {
    const line = render({ pausedBy: 'system:failure-streak' }, 'none');
    expect(text(line)).toBe('Storify на паузе. Команда остановилась сама после 3 неудачных запусков подряд.');
  });

  it('adds the word to the owner’s own pause', () => {
    expect(text(render({ pausedBy: 'owner' }, 'word'))).toContain('Чтобы возобновить, напишите «продолжай».');
  });

  it('adds nothing to a budget stop', () => {
    expect(text(render({ pausedBy: 'system:budget' }, 'word'))).not.toContain('продолжай');
  });
});
