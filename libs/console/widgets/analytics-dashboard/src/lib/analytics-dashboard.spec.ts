import { BreakpointObserver } from '@angular/cdk/layout';
import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  ANALYTICS_TOP_ROWS,
  AnalyticsApi,
  analyticsFixture,
  analyticsJobRow,
  type AnalyticsFailure,
  type AnalyticsFixtureVariant,
  type AnalyticsItemsRequest,
  type AnalyticsItemsResult,
  type AnalyticsStatus,
} from '@console/entities/analytics';
import { Sheet } from '@console/shared/ui';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { AnalyticsDto } from '@shared/contracts';
import { of, Subject } from 'rxjs';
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

/** Drill-down reads in flight, answered by the spec. */
let reads: { request: AnalyticsItemsRequest; resolve: (result: AnalyticsItemsResult) => void }[] = [];
const sheetOpen = vi.fn();

async function render(
  variant: AnalyticsFixtureVariant | null = 'owner',
  setup: (host: Host) => void = () => undefined,
  isPhone = false,
) {
  reads = [];
  sheetOpen.mockReset();
  sheetOpen.mockImplementation(() => ({ closed: new Subject<unknown>(), close: vi.fn() }));
  TestBed.configureTestingModule({
    imports: [Host],
    providers: [
      provideConsoleI18n(),
      provideRouter([]),
      {
        provide: BreakpointObserver,
        useValue: { observe: () => of({ matches: isPhone }), isMatched: () => isPhone },
      },
      {
        provide: AnalyticsApi,
        useValue: {
          items: (request: AnalyticsItemsRequest): Promise<AnalyticsItemsResult> =>
            new Promise((resolve) => reads.push({ request, resolve })),
        },
      },
      { provide: Sheet, useValue: { open: sheetOpen } },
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
    // The arrow is a kit icon (ADR 0017), hidden from a screen reader, which hears the words.
    expect(spend?.querySelector('tc-icon svg path')?.getAttribute('d')).toBe('M12 5v14M6 13l6 6 6-6');
    expect(spend?.querySelector('tc-icon')?.getAttribute('aria-hidden')).toBe('true');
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

    it('opens that project’s own budget on a project’s own scope, never on the account scope (#1547 P1-4)', async () => {
      const { root: accountRoot } = await render();
      expect(accountRoot.querySelector('[data-testid="analytics-open-budget"]')).toBeNull();

      TestBed.resetTestingModule();
      const { root } = await render('project');
      const link = root.querySelector('[data-testid="analytics-open-budget"]');
      expect(link?.textContent?.trim()).toBe('Бюджет проекта');
      expect(link?.getAttribute('href')).toBe('/settings/projects/team-console/team?focus=budget');
    });

    it('shows the spend by stage with the rework share, and the shared spend apart (#1562)', async () => {
      const { root } = await render();
      const stages = text(root, '[data-testid="analytics-spend-stages"]');
      expect(stages).toMatch(/На доработки — 21\s% расходов по задачам/);
      expect(stages).toMatch(/Ещё 31,40\s\$ — общие расходы/);
      expect(root.querySelector('[data-testid="analytics-spend-missing"]')).toBeNull();
    });

    it('reads a sum with unreported costs as a floor and an unreported cost as unknown, never as zero', async () => {
      const { root } = await render('partial-cost');
      expect(text(root, '[data-testid="analytics-spend-missing"]')).toContain('У 6 запусков нет данных');
      expect(root.querySelector('[data-kpi="spend"] button')?.getAttribute('aria-label')).toMatch(
        /не меньше 412\s\$/,
      );
      expect(text(root, '[data-testid="analytics-kpi-spend"]')).toMatch(/^≥ \d+\s\$$/);
      expect(text(root, 'tc-spend-card .block__sub')).toMatch(/^не меньше 412\s\$/);
      expect(text(root, '[data-testid="analytics-cost-partial"]')).toContain('У 2 PR');
      const values = [...root.querySelectorAll('.top__value')];
      expect(values[1]?.querySelector('[aria-hidden]')?.textContent).toMatch(/^≥ 21,02\s\$$/);
      expect(values[1]?.querySelector('.tc-sr-only')?.textContent).toMatch(/^не меньше 21,02\s\$$/);
      expect(values[4]?.querySelector('[aria-hidden]')?.textContent).toBe('—');
      expect(values[4]?.querySelector('.tc-sr-only')?.textContent).toBe('стоимость неизвестна');
    });

    it('says the cost is unknown, never «0 $», when no job of the period reported one', async () => {
      const { root } = await render('unknown-cost');
      expect(text(root, 'tc-spend-card .block__sub')).toBe('стоимость неизвестна');
      expect(text(root, '[data-kpi="spend"] .mon__value')).toContain('—');
      expect(text(root, '[data-testid="analytics-spend-stages"]')).toContain('стоимость неизвестна');
      expect(root.querySelector('tc-spend-card')?.textContent).not.toMatch(/не меньше 0/);
    });

    it('says a period had no task spend beside the shared one', async () => {
      const { root } = await render('shared-only');
      const stages = text(root, '[data-testid="analytics-spend-stages"]');
      expect(stages).toContain('За период нет расходов по задачам');
      expect(stages).not.toContain('На доработки');
      expect(stages).toContain('общие расходы');
    });

    it('tabulates spend by bucket, model and project', async () => {
      const { root } = await render('owner', (host) => host.tables.set(new Set(['spend'])));
      const tables = root.querySelectorAll('tc-spend-card table');
      expect(tables).toHaveLength(5);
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
      const group = strips[0]?.querySelector('.heat');
      expect(group?.getAttribute('role')).toBe('group');
      expect(group?.getAttribute('aria-label')).toContain('mac-mini: больше всего занят');
      expect(group?.getAttribute('aria-label')).toContain('Стрелки выбирают час');
      // The strip's one stop is a cell (#1242), its busiest until the reader moves.
      expect(strips[0]?.querySelectorAll('.heat__cell[tabindex="0"]')).toHaveLength(1);
    });

    it("reads the peak against the plan's limit, and alone without one (#1228)", async () => {
      const { root, host, fixture } = await render();
      expect(root.querySelector('tc-capacity-card')?.textContent).toContain('Пик одновременно: 4 из 5');
      const data = analyticsFixture();
      host.data.set({ ...data, capacity: { ...data.capacity, limit: null } });
      fixture.detectChanges();
      const card = root.querySelector('tc-capacity-card')?.textContent ?? '';
      expect(card).toContain('Пик одновременно: 4');
      expect(card).not.toContain(' из ');
    });

    it('says how runs ended with an icon, a word and a number', async () => {
      const { root } = await render();
      const outcomes = [...root.querySelectorAll('[data-testid="analytics-outcomes"] li')];
      const words = (row: Element): string =>
        [...row.querySelectorAll('button > span, button > strong')].map((part) => part.textContent).join(' ');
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

  it('gives each ranked list a screen-reader summary and reads a row’s tooltip facts after its value (#1221)', async () => {
    const { root } = await render();
    const quality = root.querySelector('tc-quality-card');
    const summaries = [...(quality?.querySelectorAll('figcaption .tc-sr-only') ?? [])].map(
      (node) => node.textContent?.trim() ?? '',
    );
    expect(summaries.filter((line) => line.startsWith('Больше всего — '))).toHaveLength(2);
    const firstPass = quality?.querySelectorAll('tc-ranked-bars')[1];
    const row = firstPass?.querySelector('.rank__row');
    expect(row?.querySelector('.tc-sr-only')?.textContent).toMatch(/, PR: \d+/);
  });

  describe('drill-down', () => {
    const settle = async (fixture: { detectChanges: () => void; whenStable: () => Promise<unknown> }) => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };

    function answer(rows: typeof ANALYTICS_TOP_ROWS, next: string | null) {
      const read = reads.shift();
      if (read === undefined) {
        throw new Error('no read in flight');
      }
      read.resolve({
        ok: true,
        value: {
          metric: read.request.metric,
          bucket: read.request.bucket,
          sprint: read.request.sprint,
          outcome: read.request.outcome ?? null,
          slot: read.request.slot ?? null,
          truncated: false,
          costVisible: true,
          rows,
          next,
        },
      });
      return read.request;
    }

    it('opens a bar’s rows from the keyboard in a panel, focuses Close, and Esc gives focus back', async () => {
      const { root, fixture } = await render();
      const mark = root.querySelector<SVGRectElement>('tc-stage-bars .chart-hit');
      expect(mark?.getAttribute('role')).toBe('button');
      mark?.focus();
      mark?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      await settle(fixture);
      const panel = root.querySelector('[data-testid="analytics-drill"]');
      expect(panel?.getAttribute('role')).toBe('dialog');
      expect(panel?.querySelector('h2')?.textContent).toMatch(/^Задачи, влитые \d/);
      expect(root.querySelector('[data-testid="analytics-drill-loading"]')).not.toBeNull();
      expect(document.activeElement).toBe(root.querySelector('[data-testid="analytics-drill-close"]'));

      const request = answer(ANALYTICS_TOP_ROWS.slice(0, 2), null);
      expect(request).toMatchObject({
        project: null,
        range: '30d',
        metric: 'lead-time',
        bucket: 0,
        after: null,
      });
      await settle(fixture);
      const rows = root.querySelectorAll<HTMLAnchorElement>('[data-testid="analytics-drill-rows"] a.drow');
      expect(rows).toHaveLength(2);
      // Both rows were built in the run the run view shows today (#1228).
      const runs = root.querySelectorAll<HTMLAnchorElement>('[data-testid="analytics-drill-run"]');
      expect([...runs].map((link) => link.getAttribute('href'))).toEqual([
        '/p/team-console/run',
        '/p/team-console/run',
      ]);
      expect(runs[0]?.getAttribute('aria-label')).toBe('Открыть прогон: TC-1092');
      expect(rows[0]?.getAttribute('href')).toBe('/p/team-console/t/1092');
      expect(panel?.textContent).toContain('Показано: 2');

      root
        .querySelector('[data-testid="analytics-drill"]')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await settle(fixture);
      expect(root.querySelector('[data-testid="analytics-drill"]')).toBeNull();
      expect(document.activeElement).toBe(mark);
    });

    it('opens the jobs of an outcome, and of a load cell picked by the arrows and Enter (#1242)', async () => {
      const { root, fixture } = await render();
      root
        .querySelector<HTMLButtonElement>('[data-testid="analytics-outcome"][data-outcome="failed"]')
        ?.click();
      await settle(fixture);
      expect(answer([], null)).toMatchObject({ metric: 'outcomes', outcome: 'failed', bucket: null });
      await settle(fixture);
      expect(text(root, '#tc-analytics-drill-title')).toBe('Запуски с итогом «Ошибка» за 30 дней');

      const strip = root.querySelector('[data-testid="analytics-heats"] tc-heat-strip');
      const start = strip?.querySelector<HTMLElement>('.heat__cell[tabindex="0"]');
      const [day, hour] = (start?.dataset['cell'] ?? '').split('-').map(Number);
      start?.focus();
      start?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      fixture.detectChanges();
      const moved = strip?.querySelector<HTMLElement>('.heat__cell[tabindex="0"]');
      const expectedHour = Math.max(0, (hour ?? 0) - 1);
      expect(moved?.dataset['cell']).toBe(`${String(day)}-${String(expectedHour)}`);
      expect(document.activeElement).toBe(moved);
      expect(moved?.getAttribute('role')).toBe('button');
      moved?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      await settle(fixture);
      expect(answer([], null)).toMatchObject({
        metric: 'load',
        bucket: null,
        slot: { runner: 'r1', day, hour: expectedHour },
      });
    });

    it('returns focus to the mark on Close as well', async () => {
      const { root, fixture } = await render();
      const mark = root.querySelector<SVGRectElement>('tc-quality-card tc-line-chart .chart-hit');
      mark?.focus();
      mark?.dispatchEvent(new MouseEvent('click'));
      await settle(fixture);
      expect(answer([], null).metric).toBe('rework');
      await settle(fixture);
      expect(text(root, '[data-testid="analytics-drill-empty"]')).toBe('В этом отрезке ничего нет.');
      root.querySelector<HTMLButtonElement>('[data-testid="analytics-drill-close"]')?.click();
      await settle(fixture);
      expect(root.querySelector('[data-testid="analytics-drill"]')).toBeNull();
      expect(document.activeElement).toBe(mark);
    });

    it('pages past the first rows with «Ещё» and stops on the last page', async () => {
      const { root, fixture } = await render();
      root.querySelector<HTMLButtonElement>('[data-testid="analytics-cost-all"]')?.click();
      await settle(fixture);
      expect(answer(ANALYTICS_TOP_ROWS.slice(0, 3), '50')).toMatchObject({ metric: 'cost', bucket: null });
      await settle(fixture);
      expect(text(root, '[data-testid="analytics-drill"] p')).toContain('есть ещё');
      root.querySelector<HTMLButtonElement>('[data-testid="analytics-drill-more"]')?.click();
      await settle(fixture);
      expect(answer(ANALYTICS_TOP_ROWS.slice(3), null).after).toBe('50');
      await settle(fixture);
      expect(root.querySelectorAll('[data-testid="analytics-drill-rows"] li')).toHaveLength(5);
      expect(root.querySelector('[data-testid="analytics-drill-more"]')).toBeNull();
    });

    it('says when the rows could not be read, with a retry', async () => {
      const { root, fixture } = await render();
      root
        .querySelector<SVGRectElement>('tc-stacked-columns .chart-hit')
        ?.dispatchEvent(new MouseEvent('click'));
      await settle(fixture);
      reads.shift()?.resolve({ ok: false, failure: 'offline' });
      await settle(fixture);
      const error = root.querySelector('[data-testid="analytics-drill-error"]');
      expect(error?.getAttribute('role')).toBe('alert');
      error?.querySelector('button')?.click();
      expect(reads[0]?.request).toMatchObject({ metric: 'cost', bucket: 0 });
    });

    it('closes when the scope or range changes', async () => {
      const { root, host, fixture } = await render();
      root.querySelector<SVGRectElement>('tc-stage-bars .chart-hit')?.dispatchEvent(new MouseEvent('click'));
      await settle(fixture);
      host.data.set(analyticsFixture('project'));
      await settle(fixture);
      expect(root.querySelector('[data-testid="analytics-drill"]')).toBeNull();
    });

    it('shows a member the rows without money', async () => {
      const { root, fixture } = await render('member');
      root.querySelector<SVGRectElement>('tc-stage-bars .chart-hit')?.dispatchEvent(new MouseEvent('click'));
      await settle(fixture);
      answer(
        ANALYTICS_TOP_ROWS.map((row) => ({ ...row, cost: null })),
        null,
      );
      await settle(fixture);
      expect(root.querySelectorAll('[data-testid="analytics-drill-rows"] li')).toHaveLength(5);
      expect(root.textContent).not.toContain('$');
    });

    it("opens a tile's rows from its number (#1228)", async () => {
      const { root, fixture } = await render();
      const tile = root.querySelector<HTMLButtonElement>('[data-testid="analytics-kpi-merged"]');
      // #1517 P2-10: the name carries the number the tile settles on (WCAG 2.5.3), not a frame of its count-up.
      expect(tile?.getAttribute('aria-label')).toBe('Влито задач 38: показать, из чего сложилось число');
      tile?.click();
      await settle(fixture);
      expect(answer([], null)).toMatchObject({ metric: 'merged', bucket: null, sprint: null });
      root.querySelector<HTMLButtonElement>('[data-testid="analytics-kpi-spend"]')?.click();
      await settle(fixture);
      expect(answer([], null)).toMatchObject({ metric: 'cost', bucket: null });
    });

    it('never makes a locked or empty tile a button', async () => {
      const { root } = await render('github-project');
      expect(root.querySelector('[data-kpi="lead"] button')).toBeNull();
    });

    it('opens the jobs queued in a bucket from a queue point (#1228)', async () => {
      const { root, fixture } = await render();
      const mark = root.querySelector<SVGRectElement>('tc-capacity-card tc-line-chart .chart-hit');
      expect(mark?.getAttribute('role')).toBe('button');
      mark?.dispatchEvent(new MouseEvent('click'));
      await settle(fixture);
      expect(text(root, '[data-testid="analytics-drill"] h2')).toMatch(/^Задания, поставленные в очередь \d/);
      expect(answer([analyticsJobRow()], null)).toMatchObject({ metric: 'jobs', bucket: 0 });
      await settle(fixture);
      const row = root.querySelector('[data-testid="analytics-drill-rows"] li');
      expect(row?.textContent).toContain('ждало 12 мин');
    });

    it("opens a sprint column's done items in its project, named on the account scope (#1228)", async () => {
      const { root, fixture } = await render();
      const columns = root.querySelectorAll<SVGRectElement>('tc-delivery-card tc-column-chart .chart-hit');
      expect(columns[1]?.getAttribute('role')).toBe('button');
      columns[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      await settle(fixture);
      expect(text(root, '[data-testid="analytics-drill"] h2')).toBe('Сделано в спринте 4 · Team Console');
      expect(answer([], null)).toMatchObject({
        project: 'team-console',
        metric: 'lead-time',
        bucket: null,
        sprint: 4,
      });
    });

    it('opens a sheet on the phone with focus on Close', async () => {
      const { root, fixture } = await render('owner', () => undefined, true);
      root.querySelector<SVGRectElement>('tc-stage-bars .chart-hit')?.dispatchEvent(new MouseEvent('click'));
      await settle(fixture);
      expect(root.querySelector('[data-testid="analytics-drill"]')).toBeNull();
      expect(sheetOpen).toHaveBeenCalledTimes(1);
      const options = sheetOpen.mock.calls[0]?.[1] as { title: string; autoFocus: string };
      expect(options.title).toContain('Задачи, влитые');
      expect(options.autoFocus).toBe('.tc-sheet__close');
    });

    it('keeps the new drill when the sheet it replaces closes at once (#1221)', async () => {
      const { root, fixture } = await render('owner', () => undefined, true);
      sheetOpen.mockImplementation(() => {
        const closed = new Subject<unknown>();
        return { closed, close: () => closed.next(undefined) };
      });
      const bars = root.querySelectorAll<SVGRectElement>('tc-stage-bars .chart-hit');
      bars[0]?.dispatchEvent(new MouseEvent('click'));
      await settle(fixture);
      bars[1]?.dispatchEvent(new MouseEvent('click'));
      await settle(fixture);
      expect(sheetOpen).toHaveBeenCalledTimes(2);
      const options = sheetOpen.mock.calls[1]?.[1] as { data: { view: () => unknown } };
      expect(options.data.view()).not.toBeNull();
    });
  });
});
