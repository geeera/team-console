import { BreakpointObserver } from '@angular/cdk/layout';
import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  analyticsFixture,
  type AnalyticsFailure,
  type AnalyticsFixtureVariant,
  type AnalyticsStatus,
} from '@console/entities/analytics';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { AnalyticsDto } from '@shared/contracts';
import { of } from 'rxjs';
import { AnalyticsDashboard, type AnalyticsSection } from './analytics-dashboard';

@Component({
  imports: [AnalyticsDashboard],
  template: `<tc-analytics-dashboard
    [status]="status()"
    [data]="data()"
    [failure]="failure()"
    [readAt]="readAt"
    caption="За 30 дней · Все проекты"
    [tables]="tables()"
    [isStamping]="isStamping()"
    (retried)="retries = retries + 1"
    (tableToggled)="toggled.push($event)"
  />`,
})
class Host {
  readonly status = signal<AnalyticsStatus>('ready');
  readonly data = signal<AnalyticsDto | null>(analyticsFixture());
  readonly failure = signal<AnalyticsFailure | null>(null);
  readonly tables = signal<ReadonlySet<AnalyticsSection>>(new Set());
  readonly isStamping = signal(false);
  readonly readAt = new Date('2026-12-03T12:11:00.000Z');
  retries = 0;
  readonly toggled: AnalyticsSection[] = [];
}

async function render(
  variant: AnalyticsFixtureVariant | null = 'owner',
  setup: (host: Host) => void = () => undefined,
) {
  TestBed.configureTestingModule({
    imports: [Host],
    providers: [
      provideConsoleI18n(),
      provideRouter([]),
      {
        provide: BreakpointObserver,
        useValue: { observe: () => of({ matches: false }), isMatched: () => false },
      },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(Host);
  fixture.componentInstance.data.set(variant === null ? null : analyticsFixture(variant));
  setup(fixture.componentInstance);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  return { fixture, root, host: fixture.componentInstance };
}

const text = (root: HTMLElement, selector: string): string =>
  root.querySelector(selector)?.textContent?.trim() ?? '';
const tileLabels = (root: HTMLElement): string[] =>
  [...root.querySelectorAll('.mon__label')].map((label) => label.textContent?.trim() ?? '');

describe('AnalyticsDashboard', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('data-motion');
  });

  it('shows the owner the four numbers on the monitor and both sections', async () => {
    const { root } = await render();
    expect(tileLabels(root)).toEqual(['Потрачено', 'Влито задач', 'До слияния', 'Возвраты после ревью']);
    expect(root.querySelector('tc-delivery-card')).not.toBeNull();
    expect(root.querySelector('tc-quality-card')).not.toBeNull();
  });

  it('words every change with an arrow and a word, and speaks it in full', async () => {
    const { root } = await render();
    const spend = root.querySelector('[data-kpi="spend"] .mon__chip');
    expect(spend?.classList).toContain('mon__chip--good');
    expect(spend?.textContent).toContain('↓');
    expect(spend?.textContent).toContain('меньше');
    expect(spend?.querySelector('.tc-sr-only')?.textContent).toContain('к прошлым 30 дням');
  });

  it('gives a member «QA с первого раза» in place of the spend', async () => {
    const { root } = await render('member');
    expect(tileLabels(root)).toEqual([
      'Влито задач',
      'До слияния',
      'Возвраты после ревью',
      'QA с первого раза',
    ]);
  });

  it('locks the lead time and explains Поставка for a project on the GitHub tracker', async () => {
    const { root } = await render('github-project');
    expect(tileLabels(root)).toContain('Влито PR');
    expect(text(root, '[data-kpi="lead"] .mon__value')).toContain('—');
    expect(text(root, '[data-testid="analytics-delivery-unavailable"]')).toContain(
      'Ledger ведёт задачи в GitHub',
    );
  });

  it('compares nothing and says why under two weeks of history', async () => {
    const { root } = await render('short-history');
    expect(root.querySelector('[data-testid="analytics-short"]')).not.toBeNull();
    expect(text(root, '[data-kpi="merged"] .mon__chip')).toBe('мало данных для сравнения');
  });

  it('shows the empty state before the first job instead of zeros', async () => {
    const { root } = await render('empty');
    expect(root.querySelector('[data-testid="analytics-empty"]')).not.toBeNull();
    expect(root.querySelector('tc-analytics-monitor')).toBeNull();
  });

  it('shows the skeleton while loading', async () => {
    const { root } = await render(null, (host) => host.status.set('loading'));
    expect(root.querySelector('[data-testid="analytics-loading"]')?.getAttribute('role')).toBe('status');
  });

  it('keeps the last numbers when a refresh fails, with a retry', async () => {
    const { root, host, fixture } = await render('owner', (h) => h.failure.set('offline'));
    expect(root.querySelector('tc-analytics-monitor')).not.toBeNull();
    const stale = root.querySelector('[data-testid="analytics-stale"]');
    expect(stale?.textContent).toContain('Не удалось обновить');
    stale?.querySelector('button')?.click();
    fixture.detectChanges();
    expect(host.retries).toBe(1);
  });

  it('is a page error only when nothing was ever loaded', async () => {
    const { root } = await render(null, (host) => {
      host.status.set('error');
      host.failure.set('not-found');
    });
    expect(text(root, '[data-testid="analytics-error"]')).toContain('Такого проекта нет');
  });

  it('swaps a section’s charts for real tables', async () => {
    const { root, host, fixture } = await render();
    const toggle = root.querySelector<HTMLButtonElement>('tc-delivery-card button[aria-pressed]');
    expect(toggle?.getAttribute('aria-pressed')).toBe('false');
    toggle?.click();
    expect(host.toggled).toEqual(['delivery']);

    host.tables.set(new Set(['delivery']));
    fixture.detectChanges();
    const delivery = root.querySelector('tc-delivery-card');
    expect(delivery?.querySelectorAll('table')).toHaveLength(2);
    expect(delivery?.querySelector('tc-stage-bars')).toBeNull();
    expect(root.querySelector('tc-quality-card tc-line-chart')).not.toBeNull();
  });

  it('gives every chart a one-sentence summary and every mark a name', async () => {
    const { root } = await render();
    const summaries = [...root.querySelectorAll('figcaption .tc-sr-only')].map((p) => p.textContent?.trim());
    expect(summaries.length).toBeGreaterThanOrEqual(4);
    expect(summaries.every((summary) => (summary ?? '').length > 10)).toBe(true);
    const marks = [...root.querySelectorAll('.chart-hit')];
    expect(marks.length).toBeGreaterThan(0);
    expect(
      marks.every((mark) => mark.getAttribute('tabindex') === '0' && mark.getAttribute('aria-label')),
    ).toBe(true);
  });

  it('shows a tooltip on a mark’s focus and hides it on blur', async () => {
    const { root, fixture } = await render();
    const mark = root.querySelector<SVGRectElement>('tc-stage-bars .chart-hit');
    mark?.dispatchEvent(new FocusEvent('focus'));
    fixture.detectChanges();
    expect(root.querySelector('tc-stage-bars .tip')?.textContent).toContain('Ожидание');
    mark?.dispatchEvent(new FocusEvent('blur'));
    fixture.detectChanges();
    expect(root.querySelector('tc-stage-bars .tip')).toBeNull();
  });

  it('stamps «Влито» when the page says the count is new, but not under reduced motion', async () => {
    const stamped = await render('owner', (host) => host.isStamping.set(true));
    expect(stamped.root.querySelector('[data-testid="analytics-stamp"]')).not.toBeNull();
    TestBed.resetTestingModule();

    document.documentElement.setAttribute('data-motion', 'reduce');
    const still = await render('owner', (host) => host.isStamping.set(true));
    expect(still.root.querySelector('[data-testid="analytics-stamp"]')).toBeNull();
    expect(text(still.root, '[data-kpi="merged"] .mon__value')).toBe('38');
  });
});
