import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  AccountStopApi,
  AccountStopsStore,
  membershipFixture,
  resumePreviewFixture,
  STOP_FIXTURE_ID,
  stopDetailsFixture,
  stopStatusFixture,
  type AccountStopFailure,
} from '@console/entities/account-stop';
import { ProjectsStore } from '@console/entities/project';
import { NetworkStatus } from '@console/shared/api';
import { provideConsoleI18n } from '@console/shared/i18n';
import { ConfirmFailure, Sheet, type ConfirmItem, type ConfirmOptions } from '@console/shared/ui';
import type { AccountStopDetailsDto } from '@shared/contracts';
import { ResumeWork } from './resume-work';

const now = new Date();

describe('ResumeWork', () => {
  const online = signal(true);
  const resume = vi.fn();
  const read = vi.fn();
  let options: ConfirmOptions;
  let failure: unknown;
  let stops: AccountStopsStore;

  beforeEach(async () => {
    online.set(true);
    resume.mockReset();
    read.mockReset();
    TestBed.configureTestingModule({
      providers: [
        provideConsoleI18n(),
        { provide: AccountStopApi, useValue: { resume, read } },
        { provide: NetworkStatus, useValue: { online } },
        { provide: ProjectsStore, useValue: { bySlug: () => undefined } },
        {
          provide: Sheet,
          useValue: {
            confirm: async (given: ConfirmOptions) => {
              options = given;
              try {
                await given.action?.('', { checking: () => undefined });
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
    stops.memberships.set([membershipFixture({ stoppedAt: now.toISOString() })]);
  });

  const press = (details: AccountStopDetailsDto = stopDetailsFixture(now)): Promise<boolean> =>
    TestBed.inject(ResumeWork).open(membershipFixture(), details);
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

  it('resumes exactly the stop shown and lists what starts, what stays off and who is silent', async () => {
    resume.mockResolvedValue({ ok: true, value: {} });
    await expect(press()).resolves.toBe(true);
    expect(resume).toHaveBeenCalledWith(membershipFixture().id, STOP_FIXTURE_ID);
    expect(stops.entry()).toBeNull();
    expect(options.title).toBe('Возобновить работу в аккаунте «Студия Север»?');
    expect(texts()).toEqual([
      'Начнётся: 5 заданий из очереди. Продолжит прогон: atlas. PM ответит на 2 сообщения.',
      'Не включится: Пауза в проектах: storify. Остановка по бюджету: harbor. Выключенные расписания: atlas.',
      expect.stringContaining('Ещё не ответили: mac-studio, mac-mini.'),
    ]);
  });

  it('drops the empty parts when nothing is held', async () => {
    resume.mockResolvedValue({ ok: true, value: {} });
    await press(
      stopDetailsFixture(now, {
        jobs: [],
        preview: resumePreviewFixture({
          queuedJobs: 0,
          runs: [],
          pmMessages: 0,
          pausedProjects: [],
          budgetStoppedProjects: [],
          switchedOffSchedules: [],
        }),
      }),
    );
    expect(texts()).toEqual(['Новые задания снова смогут начинаться.']);
  });

  it('sends nothing without a network', async () => {
    online.set(false);
    await press();
    expect(resume).not.toHaveBeenCalled();
    expect(failed().message).toContain('по-прежнему остановлена');
  });

  it('a newer stop is never lifted: the page has to be read again', async () => {
    resume.mockResolvedValue({ ok: false, failure: 'superseded' satisfies AccountStopFailure });
    read.mockResolvedValue({
      ok: true,
      value: stopStatusFixture(now, { id: '01M6YSNJ00000000000000ST02' }),
    });
    await expect(press()).resolves.toBe(false);
    expect(failed().message).toContain('работу остановили снова');
    expect(failed().next?.confirm).toBe('close');
    expect(stops.entry()).toBe('stopped');
  });

  it('says who resumed it already', async () => {
    resume.mockResolvedValue({ ok: false, failure: 'already-resumed' satisfies AccountStopFailure });
    read.mockResolvedValue({
      ok: true,
      value: stopStatusFixture(now, {
        resumedAt: now.toISOString(),
        resumedBy: { you: false, name: 'Анна К.' },
      }),
    });
    await press();
    expect(failed().message).toMatch(/уже возобновлена: .*, Анна К\./);
    expect(failed().next?.confirm).toBe('none');
    expect(stops.entry()).toBeNull();
  });

  it('a lost answer that got through counts as resumed; one that did not offers a retry', async () => {
    resume.mockResolvedValue({ ok: false, failure: 'unknown' satisfies AccountStopFailure });
    read.mockResolvedValueOnce({
      ok: true,
      value: stopStatusFixture(now, { resumedAt: now.toISOString(), resumedBy: { you: true, name: null } }),
    });
    await expect(press()).resolves.toBe(true);

    read.mockResolvedValueOnce({ ok: true, value: stopStatusFixture(now) });
    await expect(press()).resolves.toBe(false);
    expect(failed().message).toContain('Работа не возобновлена');

    read.mockResolvedValueOnce({ ok: false, failure: 'unknown' });
    await press();
    expect(failed().message).toContain('Не знаем, возобновилась ли работа');
  });

  it('after no answer at all a stop that is still there proves nothing: the resume may yet arrive', async () => {
    resume.mockResolvedValue({ ok: false, failure: 'no-answer' });
    read.mockResolvedValue({ ok: true, value: stopStatusFixture(now) });
    await press();
    expect(failed().message).toContain('Не знаем, возобновилась ли работа');
  });
});
