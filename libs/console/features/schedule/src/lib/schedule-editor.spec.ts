import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { ScheduleDto, ScheduleInput } from '@shared/contracts';
import { ScheduleApi, scheduleFixture, type ScheduleResult } from '@console/entities/schedule';
import { provideConsoleI18n } from '@console/shared/i18n';
import { Sheet } from '@console/shared/ui';
import { pickSelectOption, selectOptionsOf, selectValueOf } from '@console/shared/ui/testing';
import { of } from 'rxjs';
import { ScheduleEditor } from './schedule-editor';

class FakeScheduleApi {
  read: ScheduleResult<ScheduleDto> = { ok: true, value: scheduleFixture({ enabled: false, entries: [] }) };
  /** Answers per save, in order; the last one repeats. */
  saves: ScheduleResult<ScheduleDto>[] = [];
  readonly sent: ScheduleInput[] = [];
}

class FakeSheet {
  readonly opened: unknown[] = [];
  answer = true;

  open(component: unknown) {
    this.opened.push(component);
    return { closed: of(this.answer) };
  }
}

describe('ScheduleEditor', () => {
  async function render(setup: (api: FakeScheduleApi, sheet: FakeSheet) => void = () => undefined) {
    const fake = new FakeScheduleApi();
    const sheet = new FakeSheet();
    setup(fake, sheet);
    const api = {
      read: async () => fake.read,
      save: async (_slug: string, input: ScheduleInput) => {
        fake.sent.push(input);
        const answer = fake.saves.length > 1 ? fake.saves.shift() : fake.saves[0];
        return answer ?? { ok: true, value: scheduleFixture({ ...input }) };
      },
    };
    TestBed.configureTestingModule({
      providers: [
        provideConsoleI18n(),
        { provide: ScheduleApi, useValue: api },
        { provide: Sheet, useValue: sheet },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(ScheduleEditor);
    fixture.componentRef.setInput('slug', 'team-console');
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const byTestId = (id: string) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
    };
    return { fixture, root, fake, sheet, byTestId, settle };
  }

  it('draws nothing for a 403', async () => {
    const { byTestId } = await render((api) => {
      api.read = { ok: false, failure: { kind: 'forbidden', field: null } };
    });
    expect(byTestId('schedule')).toBeNull();
    expect(byTestId('schedule-failed')).toBeNull();
  });

  it('shows a member the times as text, with no control', async () => {
    const { byTestId } = await render((api) => {
      api.read = { ok: true, value: scheduleFixture({ canManage: false }) };
    });
    expect(byTestId('schedule-readonly')?.textContent).toContain('23:15');
    expect(byTestId('schedule-enabled')).toBeNull();
    expect(byTestId('schedule-save')).toBeNull();
  });

  it('adds the prefilled time, switches on and saves under an API key without asking', async () => {
    const { byTestId, fake, sheet, settle } = await render((api) => {
      api.read = {
        ok: true,
        value: scheduleFixture({ enabled: false, entries: [], accessSource: 'api_key' }),
      };
    });
    byTestId('schedule-add')?.click();
    await settle();
    byTestId('schedule-enabled')?.click();
    await settle();
    byTestId('schedule-save')?.click();
    await settle();
    await settle();
    expect(sheet.opened).toHaveLength(0);
    expect(fake.sent).toEqual([
      {
        enabled: true,
        timezone: 'Europe/Kyiv',
        entries: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], time: '23:15' }],
        acceptUnattendedRisk: false,
      },
    ]);
    expect(byTestId('schedule-announcement')?.textContent).toContain('Расписание сохранено');
  });

  it('asks for consent before switching on under a subscription, and sends it', async () => {
    const { byTestId, fake, sheet, settle } = await render((api) => {
      api.read = { ok: true, value: scheduleFixture({ enabled: false, accessSource: 'subscription' }) };
    });
    expect(byTestId('schedule-risk')).not.toBeNull();
    byTestId('schedule-enabled')?.click();
    await settle();
    byTestId('schedule-save')?.click();
    await settle();
    expect(sheet.opened).toHaveLength(1);
    expect(fake.sent[0]?.acceptUnattendedRisk).toBe(true);
  });

  it('saves nothing when the consent is declined', async () => {
    const { byTestId, fake, settle } = await render((api, sheet) => {
      api.read = { ok: true, value: scheduleFixture({ enabled: false, accessSource: 'subscription' }) };
      sheet.answer = false;
    });
    byTestId('schedule-enabled')?.click();
    await settle();
    byTestId('schedule-save')?.click();
    await settle();
    expect(fake.sent).toEqual([]);
  });

  it('holds the save back on an invalid time and names the problem', async () => {
    const { byTestId, root, fake, settle } = await render((api) => {
      api.read = { ok: true, value: scheduleFixture() };
    });
    const time = byTestId('schedule-time') as HTMLInputElement;
    time.value = '25:00';
    time.dispatchEvent(new Event('input'));
    // The kit time field reads what was typed on blur (a click on Save blurs it first in a browser).
    time.dispatchEvent(new Event('blur'));
    await settle();
    expect(root.textContent).toContain('Введите время как ЧЧ:ММ, от 00:00 до 23:59.');
    expect(time.value).toBe('25:00');
    expect(time.getAttribute('aria-invalid')).toBe('true');
    byTestId('schedule-save')?.click();
    await settle();
    expect(fake.sent).toEqual([]);
  });

  it('toggles a weekday chip and reads a typed time on blur, saving the same payload shape (#1423 S7)', async () => {
    const { byTestId, fake, settle } = await render((api) => {
      api.read = { ok: true, value: scheduleFixture() };
    });
    const saturday = byTestId('schedule-day-sat') as HTMLButtonElement;
    expect(saturday.tagName).toBe('BUTTON');
    expect(saturday.getAttribute('aria-pressed')).toBe('false');
    expect(byTestId('schedule-day-mon')?.getAttribute('aria-pressed')).toBe('true');
    saturday.click();
    await settle();
    expect(saturday.getAttribute('aria-pressed')).toBe('true');

    const time = byTestId('schedule-time') as HTMLInputElement;
    expect(time.value).toBe('23:15');
    time.value = '7:5';
    time.dispatchEvent(new Event('input'));
    time.dispatchEvent(new Event('blur'));
    await settle();
    expect(time.value).toBe('07:05');

    byTestId('schedule-save')?.click();
    await settle();
    await settle();
    expect(fake.sent).toEqual([
      {
        enabled: true,
        timezone: 'Europe/Kyiv',
        entries: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'], time: '07:05' }],
        acceptUnattendedRisk: false,
      },
    ]);
  });

  it('shows the stored zone first even when the runtime lists it by another name, and saves a picked one (#1439)', async () => {
    const { byTestId, fake, settle } = await render((api) => {
      api.read = { ok: true, value: scheduleFixture({ timezone: 'Mars/Base' }) };
    });
    const zone = byTestId('schedule-timezone') as HTMLElement;
    expect(selectValueOf(zone)).toBe('Mars/Base');
    expect(zone.textContent?.trim()).toBe('Mars/Base');
    const listed = await selectOptionsOf(zone);
    expect(listed[0]?.value).toBe('Mars/Base');
    expect(listed.map((option) => option.value)).toContain('Europe/Berlin');

    await pickSelectOption(zone, 'Europe/Berlin');
    await settle();
    expect(selectValueOf(zone)).toBe('Europe/Berlin');
    byTestId('schedule-save')?.click();
    await settle();
    await settle();
    expect(fake.sent.map((input) => input.timezone)).toEqual(['Europe/Berlin']);
  });

  it('names the day of the next start, not only its time, and of a skip', async () => {
    const next = await render((api) => {
      api.read = { ok: true, value: scheduleFixture({ nextFireAt: '2026-12-07T21:15:00.000Z' }) };
    });
    expect(next.byTestId('schedule-status')?.textContent).toMatch(/\d+ декабря, \d\d:\d\d/);
    TestBed.resetTestingModule();
    const skipped = await render((api) => {
      const last = {
        slotAt: '2026-12-02T21:15:00.000Z',
        firedAt: '2026-12-02T21:16:00.000Z',
        outcome: 'paused' as const,
      };
      api.read = { ok: true, value: scheduleFixture({ last }) };
    });
    expect(skipped.byTestId('schedule-status')?.textContent).toMatch(
      /\d+ декабря в \d\d:\d\d пропущен: команда была на паузе/,
    );
  });

  it('labels each weekday chip with the full day name', async () => {
    const { byTestId } = await render((api) => {
      api.read = { ok: true, value: scheduleFixture() };
    });
    expect(byTestId('schedule-day-mon')?.getAttribute('aria-label')).toBe('понедельник');
  });

  it('keeps a refusal on screen', async () => {
    const { byTestId, settle } = await render((api) => {
      api.read = { ok: true, value: scheduleFixture({ enabled: false }) };
      api.saves = [{ ok: false, failure: { kind: 'offline', field: null } }];
    });
    byTestId('schedule-enabled')?.click();
    await settle();
    byTestId('schedule-save')?.click();
    await settle();
    await settle();
    expect(byTestId('schedule-save-error')?.textContent).toContain('Нет связи');
  });

  it('says that runs are skipped while the account’s work is stopped (#1559), and stays editable', async () => {
    const { fixture, byTestId, settle } = await render();
    expect(byTestId('schedule-stopped')).toBeNull();
    fixture.componentRef.setInput('isStopped', true);
    await settle();
    expect(byTestId('schedule-stopped')?.textContent).toContain('запуски по расписанию пропускаются');
    expect(byTestId('schedule-enabled')).not.toBeNull();
  });

  it('says that runs are skipped while the connected runner runs no team steps (#1734)', async () => {
    const { byTestId } = await render((api) => {
      api.read = { ok: true, value: scheduleFixture({ startRefused: true }) };
    });
    expect(byTestId('schedule-start-refused')?.textContent).toContain('пока не умеет вести команду');
    expect(byTestId('schedule-enabled')).not.toBeNull();
  });
});
