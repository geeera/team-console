import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  AccountStopApi,
  AccountStopsStore,
  membershipFixture,
  minutesFrom,
  stopDetailsFixture,
  stopJobFixture,
  stopStatusFixture,
  type AccountStopResult,
} from '@console/entities/account-stop';
import { ProjectsStore } from '@console/entities/project';
import { ResumeWork, StopEverything } from '@console/features/stop-account';
import { NetworkStatus } from '@console/shared/api';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { AccountMembershipDto, AccountStopStatusDto } from '@shared/contracts';
import { StopPanel } from './stop-panel';

const now = new Date();
const stoppedAt = stopDetailsFixture(now).stoppedAt;

describe('StopPanel', () => {
  const online = signal(true);
  const openResume = vi.fn();
  const openStop = vi.fn();
  let answer: AccountStopResult<AccountStopStatusDto>;
  let fixture: ComponentFixture<StopPanel>;
  let element: HTMLElement;

  async function show(
    given: AccountStopResult<AccountStopStatusDto>,
    account: AccountMembershipDto = membershipFixture({ stoppedAt }),
    named = false,
  ): Promise<void> {
    answer = given;
    online.set(true);
    openResume.mockReset();
    openStop.mockReset();
    TestBed.configureTestingModule({
      imports: [StopPanel],
      providers: [
        provideRouter([]),
        provideConsoleI18n(),
        { provide: AccountStopApi, useValue: { read: () => Promise.resolve(answer) } },
        { provide: NetworkStatus, useValue: { online } },
        { provide: ProjectsStore, useValue: { bySlug: () => undefined } },
        { provide: ResumeWork, useValue: { open: openResume } },
        { provide: StopEverything, useValue: { open: openStop } },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    TestBed.inject(AccountStopsStore).isOffered.set(true);
    fixture = TestBed.createComponent(StopPanel);
    fixture.componentRef.setInput('account', account);
    fixture.componentRef.setInput('named', named);
    element = fixture.nativeElement as HTMLElement;
    document.body.append(element);
    await fixture.whenStable();
  }

  afterEach(() => element.remove());

  const ok = (value: AccountStopStatusDto) => ({ ok: true, value }) as const;
  const text = (testId: string): string =>
    (element.querySelector(`[data-testid="${testId}"]`)?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const refresh = async (given: AccountStopResult<AccountStopStatusDto>): Promise<void> => {
    answer = given;
    await fixture.debugElement.injector.get(StopPanel)['reader'].refresh();
    await fixture.whenStable();
  };

  it('counts what was cancelled by what is known of it, and never says that all of it ended', async () => {
    await show(ok(stopStatusFixture(now)));
    expect(element.querySelector('h1')?.textContent).toBe('Работа остановлена');
    expect(text('stop-who')).toMatch(/^Остановили вы, /);
    expect(text('stop-summary')).toBe(
      'Отменено заданий: 6. Завершились: 2. Ждём ответа: 2. В GitHub Actions: 1. Не успели начаться: 1.',
    );
  });

  it('says that a job on a silent computer may still run, and what can be done', async () => {
    await show(ok(stopStatusFixture(now)));
    const waiting = text('stop-waiting');
    expect(waiting).toContain('Задание отменено. Ждём ответа от mac-studio');
    expect(waiting).toContain('mac-mini не на связи с');
    expect(waiting).toContain('Задание на нём может ещё идти');
    expect(waiting).toContain('Выключить компьютер или остановить на нём раннер');
  });

  it('links a job in GitHub Actions to its run and does not claim it ended', async () => {
    await show(ok(stopStatusFixture(now)));
    const link = element.querySelector('[data-testid="stop-actions"] a[target="_blank"]');
    expect(link?.getAttribute('href')).toBe('https://github.com/example/atlas/actions/runs/1234567890');
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(text('stop-actions')).toContain('Сам запуск консоль не видит');
  });

  it('an unknown cost is said to be unknown, never zero', async () => {
    await show(ok(stopStatusFixture(now)));
    expect(text('stop-ended')).toContain('Стоимость неизвестна');
    expect(text('stop-ended')).toContain('1,4');
  });

  it('says that nothing ran', async () => {
    await show(ok(stopStatusFixture(now, { jobs: [], outside: [] })));
    expect(text('stop-summary')).toContain('Ничего не выполнялось');
    expect(element.querySelector('[data-testid="stop-waiting"]')).toBeNull();
  });

  it('says how many of the cancelled jobs are listed when there are more', async () => {
    await show(ok(stopStatusFixture(now, { jobs: [stopJobFixture(now)], jobCount: 120 })));
    expect(element.textContent).toContain('Показаны 1 из 120 отменённых заданий.');
  });

  it('announces once per read that a computer answered', async () => {
    await show(ok(stopStatusFixture(now, { jobs: [stopJobFixture(now)] })));
    expect(text('stop-news')).toBe('');
    await refresh(
      ok(
        stopStatusFixture(now, {
          jobs: [stopJobFixture(now, { state: 'ended', endedAt: now.toISOString() })],
        }),
      ),
    );
    expect(text('stop-news')).toBe('mac-studio: завершено заданий: 1. Все компьютеры ответили.');
  });

  it('never says that all have answered while jobs in GitHub Actions may go on', async () => {
    const inActions = stopJobFixture(now, { id: 'job-3', state: 'actions' });
    await show(ok(stopStatusFixture(now, { jobs: [stopJobFixture(now), inActions] })));
    const ended = stopJobFixture(now, { state: 'ended', endedAt: now.toISOString() });
    await refresh(ok(stopStatusFixture(now, { jobs: [ended, inActions] })));
    expect(text('stop-news')).toBe(
      'mac-studio: завершено заданий: 1. В GitHub Actions задания могут ещё идти: 1.',
    );
  });

  it.each([
    ['unknown', 'Не знаем, остановилась ли работа в этом аккаунте'],
    ['failed', 'Работу в этом аккаунте остановить не удалось'],
  ] as const)('says of an account whose stop is %s: %s', async (failure, words) => {
    await show(ok({ stoppedAt: null, details: null }), membershipFixture());
    TestBed.inject(AccountStopsStore).setStopFailure(membershipFixture().id, failure);
    await fixture.whenStable();
    expect(text('stop-account-failed')).toContain(words);
  });

  it('opened after a resume still lists a job that may be running, until its time limit passes', async () => {
    const resumed = { resumedAt: minutesFrom(now, 0), resumedBy: { you: true, name: null }, preview: null };
    await show(ok(stopStatusFixture(now, { ...resumed, jobs: [stopJobFixture(now)] })), membershipFixture());
    expect(element.querySelector('h1')?.textContent).toBe('Работа возобновлена');
    expect(text('stop-waiting')).toContain('mac-studio');
    const overdue = stopJobFixture(now, { deadlineAt: minutesFrom(now, -1) });
    await refresh(ok(stopStatusFixture(now, { ...resumed, jobs: [overdue] })));
    expect(element.querySelector('h1')?.textContent).toBe('Работа идёт');
  });

  it('keeps the last answer and says how old it is when a read fails or the network is gone', async () => {
    await show(ok(stopStatusFixture(now)));
    await refresh({ ok: false, failure: 'unknown' });
    expect(text('stop-stale')).toContain('Не удалось обновить');
    expect(element.querySelector('[data-testid="stop-waiting"]')).not.toBeNull();

    online.set(false);
    await fixture.whenStable();
    expect(text('stop-stale')).toContain('Нет сети');
    const resume = element.querySelector<HTMLButtonElement>('[data-testid="stop-resume"]');
    expect(resume?.getAttribute('aria-disabled')).toBe('true');
    resume?.click();
    expect(openResume).not.toHaveBeenCalled();
  });

  it('a first read that failed offers a retry and hides the resume', async () => {
    await show({ ok: false, failure: 'unknown' });
    expect(element.querySelector('[data-testid="stop-error"]')).not.toBeNull();
    expect(element.querySelector('[data-testid="stop-resume"]')).toBeNull();
  });

  it('resumes the stop shown, then moves focus to the new heading', async () => {
    const status = stopStatusFixture(now);
    await show(ok(status));
    openResume.mockImplementation(() => {
      const resumedAt = minutesFrom(now, 0);
      answer = ok(stopStatusFixture(now, { resumedAt, resumedBy: { you: true, name: null }, preview: null }));
      fixture.componentRef.setInput('account', membershipFixture());
      return Promise.resolve(true);
    });
    expect(element.textContent).toContain('Новые запуски из консоли выключены.');
    element.querySelector<HTMLButtonElement>('[data-testid="stop-resume"]')?.click();
    await vi.waitFor(() => expect(text('stop-who')).toMatch(/^Возобновили вы, /));
    expect(openResume).toHaveBeenCalledWith(membershipFixture({ stoppedAt }), status.details);
    expect(document.activeElement).toBe(element.querySelector('h1'));
    // The work outside may still run, but new starts are on again.
    expect(element.textContent).toContain('Остановите их в claude.ai.');
    expect(element.textContent).not.toContain('Новые запуски из консоли выключены.');
    expect(element.querySelector('[data-testid="stop-resume"]')).toBeNull();
  });

  it('shows running work with the control and no list of an old stop', async () => {
    const resumed = { resumedAt: minutesFrom(now, 0), resumedBy: { you: true, name: null }, preview: null };
    const ended = stopJobFixture(now, { state: 'ended', endedAt: minutesFrom(now, -1) });
    await show(ok(stopStatusFixture(now, { ...resumed, jobs: [ended] })), membershipFixture());
    expect(element.querySelector('h1')?.textContent).toBe('Работа идёт');
    expect(text('stop-who')).toMatch(/^Последняя остановка: /);
    expect(element.querySelector('[data-testid="stop-ended"]')).toBeNull();
    element.querySelector<HTMLButtonElement>('[data-testid="stop-open"]')?.click();
    expect(openStop).toHaveBeenCalledOnce();
  });

  it('names the account, one level lower, when there are several', async () => {
    await show(ok(stopStatusFixture(now)), membershipFixture({ stoppedAt }), true);
    expect(element.querySelector('h1')).toBeNull();
    expect(element.querySelector('h2')?.textContent).toBe('Студия Север: работа остановлена');
    expect(element.querySelector('.stop__section')?.getAttribute('aria-level')).toBe('3');
    expect(element.querySelector('[data-testid="stop-resume"]')?.getAttribute('aria-label')).toBe(
      'Возобновить работу в аккаунте «Студия Север»…',
    );
  });
});
