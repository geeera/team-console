import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  OrchestrationApi,
  ORCHESTRATION_FIXTURE_IDS,
  pastRunFixture,
  type OrchestrationResult,
} from '@console/entities/orchestration';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { OrchestrationPastRunDto } from '@shared/contracts';
import { PastRunView } from './past-run-view';

type Answer = OrchestrationResult<OrchestrationPastRunDto>;

@Component({
  imports: [PastRunView],
  template: `<tc-past-run-view slug="team-console" repo="geeera/team-console" [runId]="runId()" />`,
})
class Host {
  readonly runId = signal<string>(ORCHESTRATION_FIXTURE_IDS.olderRun);
}

async function render(answers: Answer[]) {
  const queue = [...answers];
  const api = { getPastRun: vi.fn(async () => queue.shift() ?? new Promise<Answer>(() => undefined)) };
  TestBed.configureTestingModule({
    imports: [Host],
    providers: [provideConsoleI18n(), provideRouter([]), { provide: OrchestrationApi, useValue: api }],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(Host);
  const root = fixture.nativeElement as HTMLElement;
  const settle = async (): Promise<void> => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  await settle();
  const text = (testId: string): string =>
    root.querySelector(`[data-testid="${testId}"]`)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const has = (testId: string): boolean => root.querySelector(`[data-testid="${testId}"]`) !== null;
  return { fixture, root, api, text, has, settle };
}

const ok = (value: OrchestrationPastRunDto): Answer => ({ ok: true, value });

describe('PastRunView (#1242)', () => {
  it('reads the run named by ?run= and shows its steps and tally, its ending no longer recorded', async () => {
    const view = await render([ok(pastRunFixture())]);
    expect(view.api.getPastRun).toHaveBeenCalledWith('team-console', ORCHESTRATION_FIXTURE_IDS.olderRun);
    expect(view.root.querySelector('h1')?.textContent).toContain('Прогон от');
    expect(view.root.querySelectorAll('[data-testid="past-run-steps"] > li')).toHaveLength(2);
    expect(view.text('past-run-tally')).toContain('3');
    expect(view.text('past-run-tally')).toContain('записано только для последнего');
    expect(view.has('past-run-latest')).toBe(false);
    expect(view.root.querySelector('[data-testid="past-run-back"]')?.getAttribute('href')).toBe(
      '/p/team-console/run',
    );
  });

  it('shows the last-run card when the ending is still recorded, and says it is the latest', async () => {
    const view = await render([
      ok(pastRunFixture({ isLatest: true, ending: { reason: 'done', endedAt: '2026-11-28T11:40:00.000Z' } })),
    ]);
    expect(view.has('past-run-latest')).toBe(true);
    expect(view.has('past-run-tally')).toBe(false);
    expect(view.has('run-last')).toBe(true);
  });

  it('says a run the project does not have is not there, with no retry', async () => {
    const view = await render([{ ok: false, failure: { kind: 'not-found', slug: 'run-not-found' } }]);
    expect(view.text('past-run-not-found')).toContain('Такого прогона в проекте нет.');
    expect(view.root.querySelector('[data-testid="past-run-not-found"] button')).toBeNull();
  });

  it('offers a retry after a failed read, and shows the run once it is read', async () => {
    const view = await render([
      { ok: false, failure: { kind: 'offline', slug: null } },
      ok(pastRunFixture()),
    ]);
    const retry = view.root.querySelector<HTMLButtonElement>('[data-testid="past-run-error"] button');
    expect(retry).not.toBeNull();
    retry?.click();
    await view.settle();
    expect(view.has('past-run-error')).toBe(false);
    expect(view.has('past-run-steps')).toBe(true);
  });

  it('reads anew when the run changes', async () => {
    const view = await render([
      ok(pastRunFixture()),
      ok(pastRunFixture({ runId: '01M6YSNJ00000000000000Q999' })),
    ]);
    view.fixture.componentInstance.runId.set('01M6YSNJ00000000000000Q999');
    await view.settle();
    expect(view.api.getPastRun).toHaveBeenLastCalledWith('team-console', '01M6YSNJ00000000000000Q999');
  });
});
