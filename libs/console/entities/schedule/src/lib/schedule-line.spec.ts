import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { ScheduleDto } from '@shared/contracts';
import { provideConsoleI18n } from '@console/shared/i18n';
import { ScheduleApi } from './schedule.api';
import type { ScheduleResult } from './schedule-failure';
import { scheduleFixture } from './schedule.fixture';
import { ScheduleLine } from './schedule-line';

describe('ScheduleLine', () => {
  async function render(answer: ScheduleResult<ScheduleDto>) {
    TestBed.configureTestingModule({
      providers: [provideConsoleI18n(), { provide: ScheduleApi, useValue: { read: async () => answer } }],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(ScheduleLine);
    fixture.componentRef.setInput('slug', 'team-console');
    await fixture.whenStable();
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).querySelector('[data-testid="schedule-line"]');
  }

  it('names the next start with its day', async () => {
    const line = await render({
      ok: true,
      value: scheduleFixture({ nextFireAt: '2026-12-07T21:15:00.000Z' }),
    });
    expect(line?.getAttribute('data-kind')).toBe('next');
    expect(line?.textContent).toMatch(/\d+ декабря, \d\d:\d\d/);
  });

  it('draws nothing for a schedule that is off or a failed read', async () => {
    expect(await render({ ok: true, value: scheduleFixture({ enabled: false }) })).toBeNull();
    TestBed.resetTestingModule();
    expect(await render({ ok: false, failure: { kind: 'error', field: null } })).toBeNull();
  });
});
