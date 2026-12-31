import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { idleOrchestrationFixture, runningOrchestrationFixture } from '@console/entities/orchestration';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { OrchestrationDto } from '@shared/contracts';
import { RunBoardLine } from './run-board-line';

@Component({
  imports: [RunBoardLine],
  template: `<tc-run-board-line slug="team-console" [run]="run()" [isStopped]="isStopped()" />`,
})
class Host {
  readonly run = signal<OrchestrationDto | null>(null);
  readonly isStopped = signal(false);
}

describe('RunBoardLine (#1036, #1182)', () => {
  async function render(run: OrchestrationDto | null, isStopped = false): Promise<HTMLElement> {
    TestBed.configureTestingModule({ providers: [provideConsoleI18n(), provideRouter([])] });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.run.set(run);
    fixture.componentInstance.isStopped.set(isStopped);
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  it('is a one-line monitor with the team glyph, linking to the run view', async () => {
    const root = await render(null);
    const line = root.querySelector('[data-testid="run-board-line"]') as HTMLElement;
    expect(line.classList).toContain('tc-night');
    expect(line.querySelector('tc-team-glyph')).not.toBeNull();
    expect(line.querySelector('[data-testid="run-open"]')?.getAttribute('href')).toBe('/p/team-console/run');
    expect(line.querySelector('[data-testid="run-board-line-state"]')).toBeNull();
  });

  it('says a run waits for the resume while work is stopped (#1700)', async () => {
    const root = await render(runningOrchestrationFixture(), true);
    const state = root.querySelector('[data-testid="run-board-line-state"]')?.textContent ?? '';
    expect(state).toContain('Ждёт возобновления');
    expect(state).not.toContain('Идёт');
  });

  it('never says a waiting run is under way (#1734)', async () => {
    const root = await render(
      runningOrchestrationFixture({ state: 'waiting-owner', waitReason: 'kind-not-run' }),
    );
    const state = root.querySelector('[data-testid="run-board-line-state"]')?.textContent ?? '';
    expect(state).toContain('Ждёт');
    expect(state).not.toContain('Идёт');
  });

  it('says the step while a run is on, and nothing about an idle one', async () => {
    const running = await render(runningOrchestrationFixture());
    expect(running.querySelector('[data-testid="run-board-line-state"]')?.textContent).toMatch(/\d+/);
    TestBed.resetTestingModule();
    const idle = await render(idleOrchestrationFixture());
    expect(idle.querySelector('[data-testid="run-board-line-state"]')).toBeNull();
  });
});
