import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { JobHeldDto } from '@shared/contracts';
import { JobCard } from './job-card';
import { JobHeldLine } from './job-held-line';
import { heldOf, jobHeldLineOf, limitWaitSummaryOf } from './job-held.model';
import { jobFixture, queuedJobFixture } from './job.fixture';

// #1326 UX §6.1: the held line per reason, the owner's and a member's variant.

const RUNNER = '01KC0000000000000000000RA1';
const NOW = new Date(2026, 11, 10, 12, 0).getTime();
const TODAY = new Date(2026, 11, 10, 18, 0).toISOString();
const TOMORROW = new Date(2026, 11, 11, 9, 0).toISOString();

const held = (overrides: Partial<JobHeldDto> = {}): JobHeldDto => ({
  reason: 'limit-reset',
  until: TODAY,
  cap: 0,
  runnerId: null,
  ...overrides,
});

describe('jobHeldLineOf', () => {
  it.each<[string, JobHeldDto, string, number | null]>([
    [
      'stopped work',
      held({ reason: 'account-stopped', until: null, cap: null }),
      'jobs.hold.accountStopped',
      null,
    ],
    ['a reset today', held(), 'jobs.hold.limitReset', null],
    ['a reset another day', held({ until: TOMORROW }), 'jobs.hold.limitResetDay', null],
    ['a reset not known', held({ until: null }), 'jobs.hold.limitUnknown', null],
    [
      'the owner’s policy cap',
      held({ reason: 'policy-cap', cap: 2, runnerId: RUNNER }),
      'jobs.hold.policyCap',
      2,
    ],
    [
      'the owner’s runner cap',
      held({ reason: 'runner-cap', cap: 1, runnerId: RUNNER }),
      'jobs.hold.runnerCap',
      1,
    ],
    ['the team’s cap', held({ reason: 'team-cap', until: null, cap: 2 }), 'jobs.hold.teamCap', 2],
    ['the plan’s cap', held({ reason: 'plan-cap', until: null, cap: 4 }), 'jobs.hold.planCap', 4],
    [
      'a member’s full runner',
      held({ reason: 'runner-cap', until: null, cap: null }),
      'jobs.hold.slot',
      null,
    ],
  ])('words %s', (_label, hold, key, count) => {
    expect(jobHeldLineOf(hold, 'mac-mini', NOW)).toMatchObject({ key, count });
  });

  it('names the runner of a runner cap only', () => {
    expect(
      jobHeldLineOf(held({ reason: 'runner-cap', cap: 1, runnerId: RUNNER }), 'mac-mini', NOW).runner,
    ).toBe('mac-mini');
    expect(jobHeldLineOf(held(), 'mac-mini', NOW).runner).toBeNull();
  });
});

describe('heldOf and limitWaitSummaryOf', () => {
  it('reads a hold on a queued job only', () => {
    expect(heldOf(queuedJobFixture({ held: held() }))).toEqual(held());
    expect(heldOf(queuedJobFixture({ held: null }))).toBeNull();
    expect(heldOf(jobFixture({ held: held() }))).toBeNull();
  });

  it('counts the jobs waiting for a reset, with the earliest known one', () => {
    const jobs = [
      queuedJobFixture({ held: held({ until: TOMORROW }) }),
      queuedJobFixture({ held: held({ until: TODAY }) }),
      queuedJobFixture({ held: held({ until: null }) }),
      queuedJobFixture({ held: held({ reason: 'team-cap', until: null, cap: 2 }) }),
    ];
    expect(limitWaitSummaryOf(jobs)).toEqual({ count: 3, until: TODAY });
    expect(limitWaitSummaryOf([queuedJobFixture()])).toBeNull();
  });
});

@Component({
  imports: [JobHeldLine],
  template: `<tc-job-held-line
    [held]="held()"
    [isOwner]="isOwner()"
    runnerName="mac-mini"
    [nowMs]="now"
    [limitsLink]="['/limits']"
  />`,
})
class Host {
  readonly held = signal<JobHeldDto>(held());
  readonly isOwner = signal(true);
  readonly now = NOW;
}

describe('JobHeldLine', () => {
  function render(change: (host: Host) => void = () => undefined): HTMLElement {
    TestBed.configureTestingModule({ imports: [Host], providers: [provideConsoleI18n(), provideRouter([])] });
    const fixture = TestBed.createComponent(Host);
    change(fixture.componentInstance);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('says until when, with «Подробнее» to the limits page for the owner', () => {
    const root = render();
    const line = root.querySelector('[data-testid="job-held"]') as HTMLElement;
    expect(line.dataset['reason']).toBe('limit-reset');
    expect(line.textContent).toMatch(/Ждёт сброса лимита в \d{2}:\d{2}/);
    expect(root.querySelector('[data-testid="job-held-more"]')?.getAttribute('href')).toBe('/limits');
    // The icon is decorative; the words carry the state.
    expect(root.querySelector('tc-icon')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('gives nobody the limits link for a stop: the limits do not explain it (#1559)', () => {
    const root = render((host) => host.held.set(held({ reason: 'account-stopped', until: null, cap: null })));
    expect(root.querySelector('[data-testid="job-held"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="job-held-more"]')).toBeNull();
  });

  it('gives a member the same time without the link', () => {
    const root = render((host) => host.isOwner.set(false));
    expect(root.textContent).toMatch(/Ждёт сброса лимита в \d{2}:\d{2}/);
    expect(root.querySelector('[data-testid="job-held-more"]')).toBeNull();
  });

  it.each<[JobHeldDto, string]>([
    [held({ reason: 'policy-cap', cap: 1, runnerId: RUNNER }), 'по правилу лимитов сейчас до 1 сессии сразу'],
    [held({ reason: 'policy-cap', cap: 2, runnerId: RUNNER }), 'до 2 сессий сразу, все заняты'],
    [
      held({ reason: 'runner-cap', until: null, cap: 2, runnerId: RUNNER }),
      'Ждёт места на раннере mac-mini: до 2 сразу',
    ],
    [held({ reason: 'team-cap', until: null, cap: 2 }), 'Ждёт места: в команде до 2 задач сразу'],
    [held({ reason: 'plan-cap', until: null, cap: 4 }), 'Ждёт места: тариф аккаунта — до 4 заданий сразу'],
    [held({ reason: 'runner-cap', until: null, cap: null }), 'Ждёт свободного места'],
    [held({ until: null }), 'Ждёт, пока освободится лимит Claude'],
  ])('words the hold %#', (hold, words) => {
    expect(render((host) => host.held.set(hold)).textContent).toContain(words);
  });
});

@Component({
  imports: [JobCard],
  template: `<tc-job-card [job]="job" [isOwner]="false" />`,
})
class CardHost {
  readonly job = queuedJobFixture({ held: held({ reason: 'team-cap', until: null, cap: 2 }) });
}

describe('JobCard with a held job', () => {
  it('shows the reason as the «Раннер» value', () => {
    TestBed.configureTestingModule({
      imports: [CardHost],
      providers: [provideConsoleI18n(), provideRouter([])],
    });
    const fixture = TestBed.createComponent(CardHost);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="job-runner"]')?.textContent).toContain(
      'в команде до 2 задач сразу',
    );
    expect(root.textContent).not.toContain('Ждёт свободного раннера');
  });
});
