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
    (projectPicked)="picked.push($event)"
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
  readonly picked: string[] = [];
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

  describe('Расходы', () => {
    it('shows the owner spend by family, by model, the cost per item and the five dearest', async () => {
      const { root } = await render();
      const spend = root.querySelector('tc-spend-card');
      expect(spend?.querySelectorAll('tc-stacked-columns .chart-hit')).toHaveLength(5);
      expect(spend?.querySelector('.legend')?.textContent).toContain('Разработка');
      expect(spend?.querySelector('.legend')?.textContent).toContain('56');
      expect(text(root, '[data-testid="analytics-cost-per-item"]')).toMatch(/^9,40\s\$$/);
      const top = [...(spend?.querySelectorAll<HTMLAnchorElement>('.top__row') ?? [])];
      expect(top).toHaveLength(5);
      expect(top[0]?.getAttribute('href')).toBe('/p/team-console/t/1092');
      expect(top[2]?.getAttribute('href')).toBe('/p/team-console/prs/455');
      expect(spend?.querySelector('[data-testid="analytics-spend-locked"]')).toBeNull();
    });

    it('says which money is the subscription’s API equivalent', async () => {
      const mixed = await render();
      expect(text(mixed.root, '[data-testid="analytics-money-note"]')).toBe(
        'включая эквивалент подписки: Ledger',
      );
      TestBed.resetTestingModule();
      const subscription = await render('github-project');
      expect(text(subscription.root, '[data-testid="analytics-money-note"]')).toBe('по ценам API · подписка');
      TestBed.resetTestingModule();
      const apiKey = await render('project');
      expect(apiKey.root.querySelector('[data-testid="analytics-money-note"]')).toBeNull();
    });

    it('shows a member one locked line and no money or runner name anywhere', async () => {
      const { root } = await render('member');
      expect(text(root, '[data-testid="analytics-spend-locked"]')).toBe('Расходы видны владельцу аккаунта');
      expect(root.querySelector('tc-spend-card button[aria-pressed]')).toBeNull();
      expect(root.textContent).not.toContain('$');
      expect(root.textContent).not.toContain('mac-mini');
      expect(root.textContent).not.toContain('build-box');
      expect(root.querySelector('tc-capacity-card')?.textContent).toContain('Раннер 1');
    });

    it('swaps the family chart for projects on the account scope, and a pick narrows the scope', async () => {
      const { root, host, fixture } = await render();
      const toggle = root.querySelector<HTMLButtonElement>('[data-testid="analytics-by-project"]');
      toggle?.click();
      fixture.detectChanges();
      expect(toggle?.getAttribute('aria-pressed')).toBe('true');
      expect(root.querySelector('tc-spend-card tc-stacked-columns')).toBeNull();
      const rows = root.querySelectorAll<HTMLButtonElement>(
        '[data-testid="analytics-spend-projects"] button',
      );
      expect([...rows].map((row) => row.querySelector('.rank__name')?.textContent)).toEqual([
        'Team Console',
        'Ledger',
      ]);
      rows[1]?.click();
      expect(host.picked).toEqual(['ledger']);
    });

    it('offers no project split on a project’s own scope', async () => {
      const { root } = await render('project');
      expect(root.querySelector('[data-testid="analytics-by-project"]')).toBeNull();
    });

    it('tabulates spend by bucket, model and project', async () => {
      const { root } = await render('owner', (host) => host.tables.set(new Set(['spend'])));
      const tables = root.querySelectorAll('tc-spend-card table');
      expect(tables).toHaveLength(4);
      expect(tables[0]?.querySelectorAll('tbody tr')).toHaveLength(5);
      expect(tables[0]?.querySelector('thead')?.textContent).toContain('Проверки');
    });
  });

  describe('Мощности', () => {
    it('draws the queue median and p90 with their end labels', async () => {
      const { root } = await render();
      const chart = root.querySelector('tc-capacity-card tc-line-chart');
      expect(chart?.querySelectorAll('.line__line')).toHaveLength(2);
      const ends = [...(chart?.querySelectorAll('.chart-value') ?? [])].map((label) =>
        label.textContent?.trim(),
      );
      expect(ends).toEqual(['p90 14', 'медиана 3,0']);
    });

    it('gives each runner a load strip named for the owner, one keyboard stop each', async () => {
      const { root } = await render();
      const strips = root.querySelectorAll('[data-testid="analytics-heats"] tc-heat-strip');
      expect(strips).toHaveLength(2);
      expect(strips[0]?.querySelector('.heat__name')?.textContent).toBe('mac-mini');
      expect(strips[0]?.querySelectorAll('.heat__cell')).toHaveLength(7 * 24);
      const stop = strips[0]?.querySelector('.heat');
      expect(stop?.getAttribute('tabindex')).toBe('0');
      expect(stop?.getAttribute('aria-label')).toContain('mac-mini: больше всего занят');
    });

    it('says how runs ended with an icon, a word and a number', async () => {
      const { root } = await render();
      const outcomes = [...root.querySelectorAll('[data-testid="analytics-outcomes"] li')];
      const words = (row: Element): string =>
        [...row.querySelectorAll(':scope > span, :scope > strong')].map((part) => part.textContent).join(' ');
      expect(outcomes.map(words)).toEqual(['Готово 196', 'Ошибка 7', 'Потеряна 2', 'Отменена 3']);
      expect(outcomes.every((row) => row.querySelector('tc-icon') !== null)).toBe(true);
      expect(root.querySelector('tc-capacity-card')?.textContent).toMatch(/94\s%\sбез сбоев/);
    });

    it('tabulates the queue, the load, the peaks and the outcomes', async () => {
      const { root } = await render('owner', (host) => host.tables.set(new Set(['capacity'])));
      const tables = root.querySelectorAll('tc-capacity-card table');
      expect(tables).toHaveLength(4);
      expect(tables[1]?.querySelectorAll('thead th')).toHaveLength(8);
      expect(root.querySelector('tc-capacity-card tc-heat-strip')).toBeNull();
    });
  });

  it('makes every ranked row a keyboard stop with its tooltip (#1221)', async () => {
    const { root, fixture } = await render();
    const rows = [...root.querySelectorAll<HTMLElement>('tc-quality-card .rank__row')];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.getAttribute('tabindex') === '0')).toBe(true);
    rows[0]?.dispatchEvent(new FocusEvent('focus'));
    fixture.detectChanges();
    expect(root.querySelector('tc-quality-card tc-ranked-bars .tip')?.textContent).toContain('QA');
  });
});
