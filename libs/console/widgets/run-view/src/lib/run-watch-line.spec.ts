import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  jobWatchFixture,
  runJobFixture,
  runStepFixture,
  type JobWatchChipState,
} from '@console/entities/orchestration';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { JobDto, OrchestrationRunChildDto, OrchestrationRunStepDto } from '@shared/contracts';
import { RunChild } from './run-child';
import { RunStep } from './run-step';
import { RunWatchLine } from './run-watch-line';

const NOW = Date.parse('2026-12-02T15:00:00.000Z');
const LEASE = new Date(NOW + 60_000).toISOString();
const STARTED = new Date(NOW - 18 * 60_000).toISOString();

const held = (overrides: Partial<JobDto> = {}): JobDto =>
  runJobFixture({
    state: 'running',
    startedAt: STARTED,
    claimedAt: STARTED,
    finishedAt: null,
    result: null,
    leaseUntil: LEASE,
    watch: jobWatchFixture(),
    ...overrides,
  });

@Component({
  imports: [RunWatchLine],
  template: `<tc-run-watch-line [job]="job()" [nowMs]="now" />`,
})
class LineHost {
  readonly job = signal<JobDto>(held());
  readonly now = NOW;
}

@Component({
  imports: [RunChild, RunStep],
  template: `
    <tc-run-step [step]="step()" [open]="open()" [nowMs]="now" />
    <tc-run-child [child]="child()" [nowMs]="now" />
  `,
})
class RowsHost {
  readonly step = signal<OrchestrationRunStepDto>(runStepFixture({ job: held(), next: null }));
  readonly open = signal(false);
  readonly child = signal<OrchestrationRunChildDto>({
    job: held({ id: '01M6YSNJ00000000000000T001', kind: 'task', role: 'dev', items: [412] }),
    prNumber: null,
  });
  readonly now = NOW;
}

async function render<T>(host: new () => T) {
  TestBed.configureTestingModule({ imports: [host], providers: [provideConsoleI18n()] });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(host);
  fixture.detectChanges();
  await fixture.whenStable();
  const root = fixture.nativeElement as HTMLElement;
  const text = (selector: string): string =>
    root.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  return { fixture, root, text, host: fixture.componentInstance };
}

async function line(job: JobDto) {
  const view = await render(LineHost);
  view.host.job.set(job);
  view.fixture.detectChanges();
  await view.fixture.whenStable();
  return view;
}

describe('RunWatchLine (#1320 S3)', () => {
  it('S16a: a meter and «Контекст: 186 тыс. из 300 тыс.», no session part and no chip', async () => {
    const { root, text } = await line(held());
    const meter = root.querySelector('tc-meter');
    expect(meter?.getAttribute('aria-hidden')).toBe('true');
    expect(meter?.querySelector('.tc-meter__fill--appear')).toBeNull();
    expect(text('[data-testid="run-watch-context"]')).toBe('Контекст: 186 тыс. из 300 тыс.');
    expect(root.querySelector('[data-testid="run-watch-chip"]')).toBeNull();
  });

  it('with a second session the text ends «· сессия 2»', async () => {
    const { text } = await line(held({ watch: jobWatchFixture({ sessions: 2, restarts: 1 }) }));
    expect(text('[data-testid="run-watch-context"]')).toBe('Контекст: 186 тыс. из 300 тыс. · сессия 2');
  });

  it.each<[JobWatchChipState, Partial<Parameters<typeof jobWatchFixture>[0]>, string, string]>([
    ['near-limit', {}, 'warning', 'Контекст почти заполнен'],
    ['handoff', {}, 'neutral', 'Передаёт состояние'],
    ['restarting', {}, 'neutral', 'Запускает новую сессию'],
    ['silent', { silentForSeconds: 720 }, 'warning', 'Молчит 12 мин'],
    ['nudged', { nudges: 1 }, 'warning', 'Напомнили: 1'],
    ['escalated', {}, 'danger', 'Остановился без отчёта'],
  ])('%s shows one chip, tone %s', async (state, extra, tone, copy) => {
    const { root, text } = await line(held({ watch: jobWatchFixture({ state, ...extra }) }));
    const chips = root.querySelectorAll('[data-testid="run-watch-chip"]');
    expect(chips).toHaveLength(1);
    expect(chips[0]?.getAttribute('data-state')).toBe(state);
    if (tone !== 'neutral') {
      expect(chips[0]?.classList).toContain(`tc-chip--${tone}`);
    }
    expect(text('[data-testid="run-watch-chip"]')).toBe(copy);
  });

  it('before the first reply shows the chip alone', async () => {
    const { root } = await line(held({ watch: jobWatchFixture({ state: 'silent', contextTokens: 0 }) }));
    expect(root.querySelector('tc-meter')).toBeNull();
    expect(root.querySelector('[data-testid="run-watch-chip"]')).not.toBeNull();
  });

  it('over the limit says the real numbers and fills the meter', async () => {
    const { root, text } = await line(held({ watch: jobWatchFixture({ contextTokens: 312_000 }) }));
    expect(text('[data-testid="run-watch-context"]')).toBe('Контекст: 312 тыс. из 300 тыс.');
    expect((root.querySelector('.tc-meter__fill') as HTMLElement).style.inlineSize).toBe('100%');
  });

  it('S11: a lapsed lease keeps the numbers and hides the chip', async () => {
    const lapsed = new Date(NOW - 60_000).toISOString();
    const { root } = await line(
      held({ leaseUntil: lapsed, watch: jobWatchFixture({ state: 'near-limit' }) }),
    );
    expect(root.querySelector('[data-testid="run-watch-context"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="run-watch-chip"]')).toBeNull();
  });

  it.each<[string, JobDto]>([
    ['queued', held({ state: 'queued', leaseUntil: null })],
    ['watch null', held({ watch: null })],
    ['final without history', runJobFixture()],
  ])('%s: the line is hidden', async (_name, job) => {
    const { root } = await line(job);
    const host = root.querySelector('tc-run-watch-line') as HTMLElement;
    expect(host.classList).toContain('run-watch--none');
    expect(host.textContent?.trim()).toBe('');
  });

  it('S16e and S17d: a final job says its history and the danger chip', async () => {
    const { root, text } = await line(
      runJobFixture({
        state: 'finished',
        result: { summary: 'Готово.', metrics: { sessions: 2, restarts: 1, nudges: 1, stall: 'escalated' } },
      }),
    );
    expect(root.querySelector('tc-meter')).toBeNull();
    expect(text('[data-testid="run-watch-finished"]')).toBe('Сессий: 2 · перезапусков: 1 · напоминаний: 1');
    const chip = root.querySelector('[data-testid="run-watch-chip"]');
    expect(chip?.classList).toContain('tc-chip--danger');
    expect(chip?.textContent?.trim()).toBe('Остановился без отчёта');
  });
});

describe('the watch line on its rows', () => {
  it('a step: outside the toggle, the toggle name unchanged, visible while collapsed', async () => {
    const view = await render(RowsHost);
    view.host.step.set(
      runStepFixture({ job: held({ watch: jobWatchFixture({ state: 'near-limit' }) }), next: null }),
    );
    view.fixture.detectChanges();
    const step = view.root.querySelector('[data-testid="run-step"]') as HTMLElement;
    const toggle = step.querySelector('[data-testid="run-step-toggle"]') as HTMLElement;
    const watch = step.querySelector('tc-run-watch-line') as HTMLElement;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.contains(watch)).toBe(false);
    expect(toggle.textContent).not.toContain('Контекст');
    expect(toggle.nextElementSibling).toBe(watch);
    expect(watch.classList).toContain('run-step__watch');
    expect(watch.textContent).toContain('Контекст почти заполнен');
  });

  it('a child: inline after the elapsed time, in the order meter, text, chip', async () => {
    const view = await render(RowsHost);
    view.host.child.update((child) => ({
      ...child,
      job: { ...child.job, watch: jobWatchFixture({ state: 'nudged', nudges: 1 }) },
    }));
    view.fixture.detectChanges();
    const row = view.root.querySelector('[data-testid="run-child"] .run-child__line') as HTMLElement;
    const watch = row.querySelector('tc-run-watch-line') as HTMLElement;
    expect(watch.previousElementSibling?.textContent).toContain('идёт 18 мин');
    expect([...watch.children].map((child) => child.tagName.toLowerCase())).toEqual([
      'tc-meter',
      'span',
      'tc-chip',
    ]);
  });

  it('no live region carries the watch line', async () => {
    const view = await render(RowsHost);
    for (const watch of view.root.querySelectorAll('tc-run-watch-line')) {
      expect(watch.closest('[aria-live]')).toBeNull();
    }
  });
});

describe('RunChild state', () => {
  it('shows a task the runner does not run as not started, never in red (#1734)', async () => {
    const view = await render(RowsHost);
    const show = async (reason: string): Promise<HTMLElement> => {
      view.host.child.update((child) => ({
        ...child,
        job: { ...child.job, state: 'failed', result: { summary: 'ended', metrics: { reason } } },
      }));
      view.fixture.detectChanges();
      await view.fixture.whenStable();
      return view.root.querySelector('[data-testid="run-child-state"]') as HTMLElement;
    };
    const refused = await show('kind-not-run');
    expect(refused.textContent?.trim()).toBe('Не начался');
    expect(refused.classList).not.toContain('tc-chip--danger');
    const failed = await show('exit');
    expect(failed.textContent?.trim()).toBe('Сбой');
    expect(failed.classList).toContain('tc-chip--danger');
  });
});
