import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import {
  ACCOUNT_FIXTURE_ID,
  AccountStopApi,
  AccountStopsStore,
  membershipFixture,
  STOP_FIXTURE_ID,
  type AccountStopResult,
  type PressedStop,
} from '@console/entities/account-stop';
import { ProjectsStore } from '@console/entities/project';
import { NetworkStatus } from '@console/shared/api';
import { provideConsoleI18n } from '@console/shared/i18n';
import { ConfirmFailure, Sheet, type ConfirmItem, type ConfirmOptions } from '@console/shared/ui';
import type { AccountStopStatusDto } from '@shared/contracts';
import { FOCUS_HEADING_STATE, StopEverything } from './stop-everything';

const at = '2026-12-25T12:05:00.000Z';
const SECOND_ID = '01M6YSNJ0000000000000000A2';
const stopped = {
  ok: true,
  value: { id: STOP_FIXTURE_ID, stoppedAt: at, cancelledJobs: 1, wasOpen: false },
} as const;
const lost = { ok: false, failure: 'unknown' } as const;

describe('StopEverything', () => {
  const online = signal(true);
  let stop: ReturnType<typeof vi.fn<(id: string) => Promise<AccountStopResult<PressedStop>>>>;
  let read: ReturnType<typeof vi.fn<(id: string) => Promise<AccountStopResult<AccountStopStatusDto>>>>;
  let accounts: ReturnType<typeof vi.fn<AccountStopApi['accounts']>>;
  let navigateByUrl: ReturnType<typeof vi.fn>;
  let options: ConfirmOptions;
  /** What Confirm's action ended with: `null` for success. */
  let failure: unknown;
  let checking: string[];
  let stops: AccountStopsStore;

  beforeEach(async () => {
    online.set(true);
    stop = vi.fn();
    read = vi.fn();
    accounts = vi.fn().mockResolvedValue(lost);
    navigateByUrl = vi.fn().mockResolvedValue(true);
    checking = [];
    TestBed.configureTestingModule({
      providers: [
        provideConsoleI18n(),
        { provide: AccountStopApi, useValue: { stop, read, accounts } },
        { provide: NetworkStatus, useValue: { online } },
        { provide: Router, useValue: { navigateByUrl } },
        {
          provide: ProjectsStore,
          useValue: {
            active: () => [
              { displayName: 'storify', tracker: 'github', accountId: ACCOUNT_FIXTURE_ID },
              { displayName: 'atlas', tracker: 'console', accountId: ACCOUNT_FIXTURE_ID },
              { displayName: 'foreign', tracker: 'github', accountId: 'another' },
            ],
          },
        },
        {
          provide: Sheet,
          useValue: {
            // Presses Confirm at once, as the owner does.
            confirm: async (given: ConfirmOptions) => {
              options = given;
              try {
                await given.action?.('', { checking: (message) => checking.push(message) });
                failure = null;
                return true;
              } catch (error: unknown) {
                failure = error;
                return false;
              }
            },
          },
        },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    stops = TestBed.inject(AccountStopsStore);
    stops.memberships.set([membershipFixture()]);
  });

  const press = (): Promise<boolean> => TestBed.inject(StopEverything).open();
  const failed = (): ConfirmFailure => {
    if (!(failure instanceof ConfirmFailure)) {
      throw new Error('expected a ConfirmFailure');
    }
    return failure;
  };
  const texts = (): string[] =>
    (options.items ?? []).map((item) => {
      const { lead, text } = item as ConfirmItem;
      return `${lead ?? ''} ${text}`.trim();
    });

  it('stops the account, shows it as stopped and opens the page at its heading', async () => {
    stop.mockResolvedValue(stopped);
    await expect(press()).resolves.toBe(true);
    expect(stops.entry()).toBe('stopped');
    expect(navigateByUrl).toHaveBeenCalledWith('/stop', { state: FOCUS_HEADING_STATE });
    expect(read).not.toHaveBeenCalled();
  });

  it('says what stops, what may be lost and that an offline computer may go on, naming only own GitHub projects', async () => {
    stop.mockResolvedValue(stopped);
    await press();
    expect(options.tone).toBe('danger');
    expect(texts()).toHaveLength(4);
    expect(texts()[0]).toContain('Компьютер без связи может ещё работать над заданием');
    expect(texts()[3]).toContain('storify');
    expect(texts()[3]).not.toContain('foreign');
  });

  it('names the accounts when there are several, and says that a member’s account is not affected', async () => {
    stops.memberships.set([
      membershipFixture(),
      membershipFixture({ id: SECOND_ID, name: 'Личный' }),
      membershipFixture({ id: 'member', name: 'Чужой', role: 'member' }),
    ]);
    stop.mockResolvedValue(stopped);
    await press();
    expect(texts()[0]).toBe('Аккаунты: Студия Север, Личный.');
    expect(texts().at(-1)).toBe('Аккаунты, где вы участник, это не затронет.');
    expect(stop.mock.calls.map(([id]) => id)).toEqual([ACCOUNT_FIXTURE_ID, SECOND_ID]);
  });

  it('sends nothing without a network and says that nothing stopped', async () => {
    online.set(false);
    await expect(press()).resolves.toBe(false);
    expect(stop).not.toHaveBeenCalled();
    expect(failed().message).toContain('Ничего не остановлено');
    expect(navigateByUrl).not.toHaveBeenCalled();
  });

  it('looks a lost answer up: stopped after all', async () => {
    stop.mockResolvedValue(lost);
    read.mockResolvedValue({ ok: true, value: { stoppedAt: at, details: null } });
    await expect(press()).resolves.toBe(true);
    expect(checking).toEqual(['Проверяем, остановилась ли работа…']);
    expect(stops.entry()).toBe('stopped');
  });

  it('looks a lost answer up: not stopped, so a retry is offered', async () => {
    stop.mockResolvedValue(lost);
    read.mockResolvedValue({ ok: true, value: { stoppedAt: null, details: null } });
    await press();
    expect(failed().message).toContain('Работа не остановлена');
    expect(failed().next).toBeUndefined();
  });

  it('never claims an outcome when the lookup fails too', async () => {
    stop.mockResolvedValue(lost);
    read.mockResolvedValue(lost);
    await press();
    expect(failed().message).toContain('Не знаем, остановилась ли работа');
    expect(failed().next?.confirmLabel).toBe('Остановить всё');
  });

  it('leaves only «Закрыть» to somebody who is no owner any more', async () => {
    stop.mockResolvedValue({ ok: false, failure: 'forbidden' });
    await press();
    expect(failed().next).toEqual({ confirm: 'none', cancelLabel: 'Закрыть' });
    expect(read).not.toHaveBeenCalled();
  });

  it('opens the page when one of two accounts stopped, and keeps the other one’s failure for it', async () => {
    stops.memberships.set([membershipFixture(), membershipFixture({ id: SECOND_ID, name: 'Личный' })]);
    stop.mockImplementation((id) => Promise.resolve(id === SECOND_ID ? lost : stopped));
    read.mockResolvedValue(lost);
    await expect(press()).resolves.toBe(true);
    expect([...stops.stopFailures()]).toEqual([[SECOND_ID, 'unknown']]);
  });

  it('says of the other account that it goes on only when that is known', async () => {
    stops.memberships.set([membershipFixture(), membershipFixture({ id: SECOND_ID, name: 'Личный' })]);
    stop.mockImplementation((id) => Promise.resolve(id === SECOND_ID ? lost : stopped));
    read.mockResolvedValue({ ok: true, value: { stoppedAt: null, details: null } });
    await press();
    expect([...stops.stopFailures()]).toEqual([[SECOND_ID, 'failed']]);
  });

  it('after no answer at all a read that shows no stop proves nothing: the request may yet arrive', async () => {
    stop.mockResolvedValue({ ok: false, failure: 'no-answer' });
    read.mockResolvedValue({ ok: true, value: { stoppedAt: null, details: null } });
    await press();
    expect(failed().message).toContain('Не знаем, остановилась ли работа');
  });

  it('says that the stop is switched off, offers no retry and reads again whether it is offered', async () => {
    stop.mockResolvedValue({ ok: false, failure: 'switched-off' });
    accounts.mockResolvedValue({
      ok: true,
      value: { accounts: [membershipFixture()], isStopOffered: false },
    });
    stops.isOffered.set(true);
    await press();
    expect(failed().message).toContain('Ничего не остановлено');
    expect(failed().next?.confirm).toBe('none');
    expect(read).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(stops.entry()).toBeNull());
  });

  it('shows an account that became the person’s own since the last read, still at work', async () => {
    stop.mockResolvedValue(stopped);
    accounts.mockResolvedValue({
      ok: true,
      value: {
        accounts: [membershipFixture({ stoppedAt: at }), membershipFixture({ id: SECOND_ID, name: 'Новый' })],
        isStopOffered: true,
      },
    });
    await press();
    await vi.waitFor(() =>
      expect(stops.owned().map(({ id }) => id)).toEqual([ACCOUNT_FIXTURE_ID, SECOND_ID]),
    );
    expect(stops.owned().map(({ stoppedAt }) => stoppedAt)).toEqual([at, null]);
  });
});
