import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { JobDto, JobEventDto } from '@shared/contracts';
import { JobCard } from './job-card';
import { JOB_CARD_EVENTS_SHOWN } from './job-event-tail';
import { jobEventFixture, jobFixture, queuedJobFixture } from './job.fixture';

@Component({
  imports: [JobCard],
  template: `<tc-job-card
    [job]="job()"
    [runnerName]="runner()"
    [events]="events()"
    [eventsFailed]="failed()"
    [actionsSetupLink]="['/settings', 'projects', 'storify', 'actions']"
    [showsCost]="showsCost()"
  />`,
})
class Host {
  readonly job = signal<JobDto>(jobFixture());
  readonly runner = signal('E2E Mac');
  readonly events = signal<readonly JobEventDto[]>([]);
  readonly failed = signal(false);
  readonly showsCost = signal(false);
}

describe('JobCard', () => {
  function render(change: (host: Host) => void = () => undefined): HTMLElement {
    TestBed.configureTestingModule({ imports: [Host], providers: [provideConsoleI18n(), provideRouter([])] });
    const fixture = TestBed.createComponent(Host);
    change(fixture.componentInstance);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  const text = (root: HTMLElement, id: string): string =>
    root.querySelector(`[data-testid="${id}"]`)?.textContent?.trim() ?? '';

  it('shows a finished job’s cost to the owner only (#1326)', () => {
    const finished = jobFixture({ state: 'finished', result: { metrics: { total_cost_usd: 2.1 } } });
    const owner = render((host) => {
      host.job.set(finished);
      host.showsCost.set(true);
    });
    expect(text(owner, 'job-cost').replace(/\s/g, ' ')).toBe('2,10 $');
    TestBed.resetTestingModule();
    const member = render((host) => host.job.set(finished));
    expect(member.querySelector('[data-testid="job-cost"]')).toBeNull();
  });

  it('says a kind the runner refused did not start, not that it failed (#1734)', () => {
    const root = render((host) =>
      host.job.set(jobFixture({ state: 'failed', result: { metrics: { reason: 'kind-not-run' } } })),
    );
    expect(text(root, 'job-state')).toBe('Не начался');
    expect(root.textContent).not.toContain('Сбой');
  });

  it('names the kind, the state and the runner that holds the job, labelled by its heading', () => {
    const root = render();
    const card = root.querySelector('[data-testid="job-card"]') as HTMLElement;
    const heading = root.querySelector(`#${card.getAttribute('aria-labelledby') ?? ''}`);
    expect(heading?.textContent?.trim()).toBe('Слот разработки');
    expect(card.dataset['state']).toBe('running');
    expect(text(root, 'job-state')).toBe('Выполняется');
    expect(text(root, 'job-runner')).toBe('E2E Mac');
    expect(text(root, 'job-events-none')).toContain('ещё не прислал');
  });

  it('marks only a running job as live work (#1182)', () => {
    const card = (root: HTMLElement) => root.querySelector('[data-testid="job-card"]') as HTMLElement;
    expect(card(render()).classList).toContain('tc-status-card--live');
    TestBed.resetTestingModule();
    expect(card(render((host) => host.job.set(queuedJobFixture()))).classList).not.toContain(
      'tc-status-card--live',
    );
  });

  it('says a queued job waits for a runner', () => {
    const root = render((host) => host.job.set(queuedJobFixture()));
    expect(text(root, 'job-state')).toBe('В очереди');
    expect(text(root, 'job-runner')).toBe('Ждёт свободного раннера');
    expect(root.querySelector('[data-testid="job-events-none"]')).toBeNull();
  });

  it('shows the tail of the events as plain text, never as markup', () => {
    const many = Array.from({ length: JOB_CARD_EVENTS_SHOWN + 3 }, (_, index) => jobEventFixture(index + 1));
    const root = render((host) =>
      host.events.set([
        ...many,
        jobEventFixture(99, {
          level: 'error',
          kind: 'failed',
          payload: { message: '<img src=x onerror=alert(1)>' },
        }),
      ]),
    );
    const rows = root.querySelectorAll('[data-testid="job-event"]');
    expect(rows).toHaveLength(JOB_CARD_EVENTS_SHOWN);
    const last = rows[rows.length - 1] as HTMLElement;
    expect(last.dataset['kind']).toBe('failed');
    expect(last.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(last.textContent).toContain('Ошибка');
    expect(root.querySelector('img')).toBeNull();
  });

  it("shows an ended job's summary and says when the events could not be refreshed", () => {
    const root = render((host) => {
      host.job.set(
        jobFixture({
          state: 'finished',
          finishedAt: '2026-11-11T09:30:00.000Z',
          result: { summary: 'Merged' },
        }),
      );
      host.failed.set(true);
    });
    expect(text(root, 'job-state')).toBe('Завершён');
    expect(text(root, 'job-summary')).toBe('Merged');
    expect(text(root, 'job-events-failed')).toContain('Не удалось обновить события');
  });

  it('links a dispatch failure to the Actions setup page, and nothing else', () => {
    const failed = (reason: string, dispatch: JobDto['dispatch'] = 'actions'): HTMLElement =>
      render((host) =>
        host.job.set(
          jobFixture({ dispatch, state: 'failed', result: { summary: 'x', metrics: { reason } } }),
        ),
      );
    const link = failed('dispatch-failed').querySelector<HTMLAnchorElement>(
      '[data-testid="job-actions-setup"]',
    );
    expect(link?.textContent).toContain('Проверить настройку GitHub Actions');
    expect(link?.getAttribute('href')).toBe('/settings/projects/storify/actions');
    TestBed.resetTestingModule();
    expect(failed('agent-error').querySelector('[data-testid="job-actions-setup"]')).toBeNull();
    TestBed.resetTestingModule();
    expect(failed('dispatch-failed', 'pull').querySelector('[data-testid="job-actions-setup"]')).toBeNull();
  });

  it('words the moment of the stop as the banner does (#1700)', () => {
    const finishedAt = new Date().toISOString();
    const root = render((host) =>
      host.job.set(jobFixture({ state: 'cancelled', finishedAt, result: { reason: 'account-stopped' } })),
    );
    expect(text(root, 'job-stopped')).toMatch(/^Отменено: работа остановлена сегодня в \d{2}:\d{2}$/);
  });

  // #1559: cut off before its computer said what it cost.
  it('says when "Stop everything" cancelled the job, and never that it was free', () => {
    const stopped = jobFixture({
      state: 'cancelled',
      startedAt: '2026-12-25T10:00:00.000Z',
      finishedAt: '2026-12-25T11:05:00.000Z',
      result: { reason: 'account-stopped' },
    });
    const show = (job: JobDto) =>
      render((host) => {
        host.job.set(job);
        host.showsCost.set(true);
      });
    const root = show(stopped);
    expect(text(root, 'job-stopped')).toMatch(/^Отменено: работа остановлена 25 декабря в \d{2}:05$/);
    expect(text(root, 'job-cost')).toBe('неизвестна');
    expect(root.textContent).not.toContain('account-stopped');
    TestBed.resetTestingModule();
    const reported = show({
      ...stopped,
      result: { reason: 'account-stopped', metrics: { total_cost_usd: 2.1 } },
    });
    expect(text(reported, 'job-cost').replace(/\s/g, ' ')).toBe('2,10 $');
    TestBed.resetTestingModule();
    expect(show({ ...stopped, startedAt: null }).querySelector('[data-testid="job-cost"]')).toBeNull();
  });
});
