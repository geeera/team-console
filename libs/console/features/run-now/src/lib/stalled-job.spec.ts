import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { JobsApi, queuedJobFixture, type JobFailureKind, type JobResult } from '@console/entities/job';
import { localDayOf, localTimeOf, provideConsoleI18n } from '@console/shared/i18n';
import type { JobDto } from '@shared/contracts';
import { StalledJob, type StalledJobInput } from './stalled-job';

type Answer = JobResult<JobDto>;

const SINCE = '2026-12-10T11:05:00.000Z';
const refused = (kind: JobFailureKind): Answer => ({ ok: false, failure: { kind, slug: null } });

@Component({
  imports: [StalledJob],
  template: `<tc-stalled-job
    [job]="job()"
    [offReason]="off()"
    (queued)="queued.push($event)"
    (resolved)="resolved = resolved + 1"
    (refusedByStop)="refused = refused + 1"
  />`,
})
class Host {
  readonly job = signal<StalledJobInput>({
    project: { slug: 'team-console', name: 'Team Console' },
    kind: 'slot-dev',
    nudges: 2,
    since: SINCE,
  });
  readonly queued: string[] = [];
  readonly off = signal<string | null>(null);
  resolved = 0;
  refused = 0;
}

describe('StalledJob (#1320 S3)', () => {
  async function setup(answer: Answer = { ok: true, value: queuedJobFixture() }) {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const api = {
      enqueue: vi.fn(async () => {
        await held;
        return answer;
      }),
    };
    TestBed.configureTestingModule({
      imports: [Host],
      providers: [provideConsoleI18n(), provideRouter([]), { provide: JobsApi, useValue: api }],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const again = () => root.querySelector<HTMLButtonElement>('[data-testid="stalled-job-again"]');
    const text = (id: string) =>
      root.querySelector(`[data-testid="${id}"]`)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    const settle = async () => {
      release();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    return { fixture, root, api, again, text, settle };
  }

  it('says what stopped, how often the runner reminded it and when, under the project name', async () => {
    const { root, text } = await setup();
    const day = localDayOf(SINCE, 'ru');
    const time = localTimeOf(SINCE, 'ru');
    expect(text('stalled-job-body')).toBe(
      `Слот разработки остановился без отчёта. Напоминаний раннера: 2. Закончился ${day} в ${time}.`,
    );
    expect(root.querySelector('h2')?.textContent?.trim()).toBe('Team Console');
    expect(root.querySelector('[data-testid="stalled-job"]')?.getAttribute('aria-labelledby')).toBe(
      root.querySelector('h2')?.id,
    );
  });

  it('offers Run again, then the way to the team jobs, in that order', async () => {
    const { root } = await setup();
    const actions = [...root.querySelectorAll('.stalled-job__actions > *')];
    expect(actions.map((action) => action.textContent?.trim())).toEqual([
      'Запустить снова',
      'Открыть задачи команды',
    ]);
    expect(actions[1]?.getAttribute('href')).toBe('/p/team-console/board?tab=runs');
  });

  it('a kickoff gets the link alone: Run now never starts a project', async () => {
    const { fixture, root, again } = await setup();
    fixture.componentInstance.job.update((job) => ({ ...job, kind: 'kickoff' }));
    fixture.detectChanges();
    expect(again()).toBeNull();
    expect(root.querySelector('[data-testid="stalled-job-open"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="stalled-job-body"]')?.textContent).toContain('Старт проекта');
  });

  it('queues the same kind once, then tells the host', async () => {
    const { fixture, api, again, settle } = await setup();
    again()?.click();
    again()?.click();
    fixture.detectChanges();
    expect(again()?.getAttribute('aria-busy')).toBe('true');
    await settle();
    expect(api.enqueue).toHaveBeenCalledTimes(1);
    expect(api.enqueue).toHaveBeenCalledWith('team-console', 'slot-dev');
    expect(fixture.componentInstance.queued).toEqual(['slot-dev']);
    expect(fixture.componentInstance.resolved).toBe(0);
  });

  it('job-exists only means the row is stale: the host reads the list again', async () => {
    const { fixture, text, again, settle } = await setup(refused('exists'));
    again()?.click();
    await settle();
    expect(fixture.componentInstance.resolved).toBe(1);
    expect(fixture.componentInstance.queued).toEqual([]);
    expect(text('stalled-job-failure')).toBe('');
  });

  it('says why under the button on any other refusal, keeps the row and the focus target', async () => {
    const { fixture, text, again, settle } = await setup(refused('offline'));
    again()?.click();
    await settle();
    expect(fixture.componentInstance.resolved).toBe(0);
    expect(fixture.componentInstance.queued).toEqual([]);
    expect(text('stalled-job-failure')).not.toBe('');
    expect(again()?.getAttribute('aria-describedby')).toMatch(/^tc-stalled-job-failure-/);
    expect(again()?.getAttribute('aria-busy')).toBeNull();
  });

  it('off while the account’s work is stopped (#1559): says why and sends nothing', async () => {
    const { fixture, api, root } = await setup();
    fixture.componentInstance.off.set('stop.off.owner');
    fixture.detectChanges();
    const button = root.querySelector<HTMLButtonElement>('[data-testid="stalled-job-again"]');
    expect(button?.getAttribute('aria-disabled')).toBe('true');
    expect(
      root.querySelector(`#${button?.getAttribute('aria-describedby') ?? 'none'}`)?.textContent,
    ).toContain('Сначала возобновите её');
    button?.click();
    expect(api.enqueue).not.toHaveBeenCalled();
  });

  it('refused because work is stopped, tells the host; the reason then says it once, and not after a resume', async () => {
    const { fixture, text, again, settle } = await setup(refused('account-stopped'));
    again()?.click();
    await settle();
    expect(text('stalled-job-failure')).toBe('Работа остановлена. Сначала возобновите её.');
    expect(fixture.componentInstance.refused).toBe(1);
    expect(fixture.componentInstance.resolved).toBe(0);

    fixture.componentInstance.off.set('stop.off.owner');
    fixture.detectChanges();
    expect(text('stalled-job-reason')).toBe('Работа остановлена. Сначала возобновите её.');
    expect(text('stalled-job-failure')).toBe('');
    fixture.componentInstance.off.set(null);
    fixture.detectChanges();
    expect(text('stalled-job-failure')).toBe('');
  });
});
