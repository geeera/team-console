import { BreakpointObserver } from '@angular/cdk/layout';
import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import {
  ANALYTICS_MEMORY_STORAGE,
  AnalyticsApi,
  analyticsFixture,
  type AnalyticsRequest,
  type AnalyticsResult,
} from '@console/entities/analytics';
import { ProjectsStore } from '@console/entities/project';
import { provideConsoleI18n } from '@console/shared/i18n';
import { BREAKPOINTS } from '@console/shared/ui';
import { pickSelectOption, selectValueOf } from '@console/shared/ui/testing';
import { of } from 'rxjs';
import { AnalyticsPage } from './analytics.page';

interface Setup {
  readonly memory?: string | null;
  readonly answer?: AnalyticsResult;
  /** The viewport is under the sidebar's width, where the shell's top bar names the page (`BREAKPOINTS.tablet`). */
  readonly underSidebar?: boolean;
}

async function open(url: string, setup: Setup = {}) {
  const requests: AnalyticsRequest[] = [];
  let stored = setup.memory ?? null;
  const matchesOf = (query: string): boolean => setup.underSidebar === true && query === BREAKPOINTS.tablet;
  TestBed.configureTestingModule({
    providers: [
      provideConsoleI18n(),
      provideRouter([{ path: 'analytics', component: AnalyticsPage }]),
      {
        provide: AnalyticsApi,
        useValue: {
          get: async (request: AnalyticsRequest): Promise<AnalyticsResult> => {
            requests.push(request);
            return (
              setup.answer ?? {
                ok: true,
                value: analyticsFixture(request.project === null ? 'owner' : 'project'),
              }
            );
          },
        },
      },
      {
        provide: ANALYTICS_MEMORY_STORAGE,
        useValue: {
          read: () => stored,
          write: (value: string) => {
            stored = value;
          },
        },
      },
      {
        provide: ProjectsStore,
        useValue: {
          active: signal([
            { slug: 'team-console', displayName: 'Team Console' },
            { slug: 'ledger', displayName: 'Ledger' },
          ]),
        },
      },
      {
        provide: BreakpointObserver,
        useValue: {
          observe: (query: string) => of({ matches: matchesOf(query) }),
          isMatched: (query: string) => matchesOf(query),
        },
      },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(url);
  await harness.fixture.whenStable();
  harness.detectChanges();
  const router = TestBed.inject(Router);
  return {
    harness,
    router,
    requests,
    root: harness.routeNativeElement as HTMLElement,
    stored: () => stored,
  };
}

const settle = async (harness: RouterTestingHarness): Promise<void> => {
  await harness.fixture.whenStable();
  harness.detectChanges();
};

describe('AnalyticsPage', () => {
  it('reads what the URL asks for and remembers it on the device', async () => {
    const { requests, root, stored } = await open('/analytics?project=team-console&range=90d');
    expect(requests).toEqual([{ project: 'team-console', range: '90d' }]);
    expect(root.querySelector('h1')?.textContent).toContain('Аналитика');
    expect(JSON.parse(stored() ?? '{}')).toMatchObject({ project: 'team-console', range: '90d' });
  });

  it('shows its title beside the sidebar, and under it keeps the h1 for assistive tech only (#1523)', async () => {
    const wide = await open('/analytics?range=30d');
    const shown = wide.root.querySelector('h1');
    expect(shown?.classList.contains('tc-sr-only')).toBe(false);
    TestBed.resetTestingModule();

    const { root } = await open('/analytics?range=30d', { underSidebar: true });
    const heading = root.querySelector('h1');
    expect(heading?.textContent?.trim()).toBe('Аналитика');
    expect(heading?.classList.contains('tc-sr-only')).toBe(true);
    expect(heading?.getAttribute('tabindex')).toBe('-1');
    // The header row keeps the period line and the controls.
    expect(root.querySelector('.page__head .page__meta')).not.toBeNull();
    expect(root.querySelector('.page__head [data-testid="analytics-controls"]')).not.toBeNull();
  });

  it('opens with the last choice when the URL says nothing, in place', async () => {
    const memory = JSON.stringify({ project: 'ledger', range: '7d', tables: [], mergedSeen: {} });
    const { router, requests } = await open('/analytics', { memory });
    expect(router.url).toBe('/analytics?project=ledger&range=7d');
    expect(requests).toEqual([{ project: 'ledger', range: '7d' }]);
  });

  it('opens every project over 30 days the first time', async () => {
    const { router } = await open('/analytics');
    expect(router.url).toBe('/analytics?range=30d');
  });

  it('switches the scope through the URL, leaving a sprint for every project', async () => {
    const { harness, router, root } = await open('/analytics?project=team-console&range=sprint');
    const select = root.querySelector<HTMLButtonElement>(
      '[data-testid="analytics-scope"]',
    ) as HTMLButtonElement;
    expect(selectValueOf(select)).toBe('team-console');
    await pickSelectOption(select, '');
    await settle(harness);
    expect(router.url).toBe('/analytics?range=30d');
  });

  it('offers «Спринт» only for one project', async () => {
    const all = await open('/analytics?range=30d');
    const labels = (root: HTMLElement): string[] =>
      [...root.querySelectorAll('[data-testid="analytics-range"] label')].map(
        (l) => l.textContent?.trim() ?? '',
      );
    expect(labels(all.root)).toEqual(['7 дней', '30 дней', '90 дней']);
    TestBed.resetTestingModule();
    const one = await open('/analytics?project=team-console&range=30d');
    expect(labels(one.root)).toEqual(['7 дней', '30 дней', '90 дней', 'Спринт']);
  });

  it('hides the scope and the period while nothing is counted for the whole account (#1423 C5)', async () => {
    const empty: AnalyticsResult = { ok: true, value: analyticsFixture('empty') };
    const all = await open('/analytics?range=30d', { answer: empty });
    await settle(all.harness);
    expect(all.root.querySelector('[data-testid="analytics-controls"]')).toBeNull();
    expect(all.root.querySelector('[data-testid="analytics-empty"]')?.textContent).toContain(
      'Пока нечего считать',
    );
    TestBed.resetTestingModule();
    // A project scope keeps them, so the way back to every project stays on screen.
    const one = await open('/analytics?project=team-console&range=30d', { answer: empty });
    await settle(one.harness);
    expect(one.root.querySelector('[data-testid="analytics-controls"]')).not.toBeNull();
  });

  it('marks the header empty under the sidebar’s width when nothing is counted, so its CSS can drop the gap above the dashboard (#1527)', async () => {
    const empty: AnalyticsResult = { ok: true, value: analyticsFixture('empty') };
    const narrow = await open('/analytics?range=30d', { answer: empty, underSidebar: true });
    await settle(narrow.harness);
    expect(narrow.root.querySelector('.page__head.page__head--empty')).not.toBeNull();
    TestBed.resetTestingModule();

    // Above the sidebar's width the title stays visible even when empty: the header still renders content.
    const wide = await open('/analytics?range=30d', { answer: empty });
    await settle(wide.harness);
    expect(wide.root.querySelector('.page__head.page__head--empty')).not.toBeNull();
    expect(wide.root.querySelector('h1')?.classList.contains('tc-sr-only')).toBe(false);
    TestBed.resetTestingModule();

    // With content the header never gets the empty marker, under the sidebar's width or not.
    const withData = await open('/analytics?range=30d', { underSidebar: true });
    await settle(withData.harness);
    expect(withData.root.querySelector('.page__head.page__head--empty')).toBeNull();
  });

  it('changes the range through the URL', async () => {
    const { harness, router, root, requests } = await open('/analytics?range=30d');
    const seven = root.querySelector<HTMLInputElement>('[data-testid="analytics-range"] input[value="7d"]');
    seven?.click();
    await settle(harness);
    expect(router.url).toBe('/analytics?range=7d');
    expect(requests.at(-1)).toEqual({ project: null, range: '7d' });
  });

  it('stamps «Влито» once for a merged count it has not shown, and remembers the count', async () => {
    document.documentElement.setAttribute('data-motion', 'full');
    const first = await open('/analytics?range=30d');
    expect(first.root.querySelector('[data-testid="analytics-stamp"]')).not.toBeNull();
    expect(JSON.parse(first.stored() ?? '{}').mergedSeen).toEqual({ '*|30d': 38 });
    const memory = first.stored();
    TestBed.resetTestingModule();

    const again = await open('/analytics?range=30d', { memory });
    expect(again.root.querySelector('[data-testid="analytics-stamp"]')).toBeNull();
    document.documentElement.removeAttribute('data-motion');
  });

  it('remembers the «Таблицей» sections', async () => {
    const { harness, root, stored } = await open('/analytics?range=30d');
    root.querySelector<HTMLButtonElement>('tc-quality-card button[aria-pressed]')?.click();
    await settle(harness);
    expect(JSON.parse(stored() ?? '{}').tables).toEqual(['quality']);
    expect(root.querySelector('tc-quality-card table')).not.toBeNull();
  });
});
