import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { analyticsFixture } from '@console/entities/analytics';
import { PROJECTS_URL } from '@console/entities/project';
import {
  accountLimitsFixture,
  limitReadingFixture,
  RunnerLimitsApi,
  RunnerLimitsStore,
  subscriptionRunnerFixture,
  type LimitsReadResult,
} from '@console/entities/runner-limits';
import { provideConsoleI18n } from '@console/shared/i18n';
import { LimitsPanel } from './limits-panel';
import { limitsTopRowsOf } from './limits-top';
import { trendDotsOf, trendPathOf } from './limits-trend';

// A pinned local noon: the reset wording («сброс в …» or «сброс <день> в …») depends on the hour (#1406 QA).
const NOW = new Date(2026, 11, 11, 12, 0);
const LATE = new Date(2026, 11, 11, 23, 0);
const inHours = (hours: number): string => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
const text = (element: Element | null | undefined): string =>
  element?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

describe('trendPathOf', () => {
  it('starts a new segment after a day without data instead of joining across it', () => {
    const path = trendPathOf([10, 20, null, 40], 100);
    expect(path.match(/M/g)).toHaveLength(2);
    expect(path).not.toContain('NaN');
  });

  it('draws nothing for a lone day, which trendDotsOf marks instead', () => {
    expect(trendPathOf([null, null, 62], 100)).toBe('M272.0 38.4');
    expect(trendDotsOf([null, null, 62], 100)).toBe('M272.0 38.4h0');
    expect(trendDotsOf([10, 20, null, 40], 100).match(/M/g)).toHaveLength(1);
    expect(trendDotsOf([10, 20, 30], 100)).toBe('');
  });
});

describe('limitsTopRowsOf', () => {
  it('takes analytics’ own first five rows and marks a subscription project’s money as API prices', () => {
    const analytics = analyticsFixture();
    const rows = limitsTopRowsOf(analytics);
    expect(rows.length).toBeLessThanOrEqual(5);
    expect(rows.map((row) => row.row)).toEqual((analytics.cost?.topItems ?? []).slice(0, 5));
  });
});

describe('LimitsPanel', () => {
  let fixture: ComponentFixture<LimitsPanel>;

  async function render(read: LimitsReadResult, projects: readonly object[] = []): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      providers: [
        provideConsoleI18n(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        RunnerLimitsStore,
        { provide: RunnerLimitsApi, useValue: { get: vi.fn(async () => read), savePolicy: vi.fn() } },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    await TestBed.inject(RunnerLimitsStore).start('acc-1');
    fixture = TestBed.createComponent(LimitsPanel);
    await fixture.whenStable();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne(PROJECTS_URL).flush(projects);
    http
      .match(() => true)
      .forEach((request) => request.flush(analyticsFixture()));
    await fixture.whenStable();
    // The `ProjectsStore` load resolves a tick after `flush()` (it is not pre-loaded like `RunnerLimitsStore`
    // above): give the zoneless scheduler one more pass so the signal's new value reaches the view.
    await new Promise((resolve) => setTimeout(resolve, 0));
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    TestBed.inject(RunnerLimitsStore).stop();
    vi.useRealTimers();
  });

  it('shows the hero, each window as one sentence with its state word, and the API-key runner’s spend', async () => {
    const host = await render({ ok: true, value: accountLimitsFixture(NOW) });
    expect(text(host.querySelector('[data-testid="limits-hero-now"]'))).toBe('до 2 сессий');
    expect(text(host.querySelector('[data-testid="limits-hero-held"]'))).toBe('3 задания');
    const [mac, ci] = Array.from(host.querySelectorAll('[data-testid="limits-runner"]'));
    const fiveHour = mac?.querySelector('[data-window="five_hour"] .tc-sr-only');
    expect(text(fiveHour)).toMatch(/^5 часов: занято 62\s%, В норме, сброс в 15:00\.$/);
    expect(text(mac?.querySelector('[data-testid="limits-runner-takes"]'))).toBe(
      'Сейчас берёт: до 2 · идёт 1',
    );
    expect(text(ci)).toContain('Окон лимитов у ключа API нет');
    expect(ci?.querySelector('[data-testid="limits-window"]')).toBeNull();
    expect(text(ci)).toContain('112,6');
  });

  it('names the next day once the reset passes midnight, as at 23:00', async () => {
    vi.setSystemTime(LATE);
    const host = await render({ ok: true, value: accountLimitsFixture(LATE) });
    const fiveHour = host.querySelector('[data-window="five_hour"] .tc-sr-only');
    const saturday = new Intl.DateTimeFormat('ru-RU', { weekday: 'short' }).format(new Date(2026, 11, 12));
    expect(text(fiveHour)).toBe(`5 часов: занято 62 %, В норме, сброс ${saturday} в 02:00.`);
  });

  it('marks a new runner’s only day on the trend instead of drawing an empty chart', async () => {
    const runner = subscriptionRunnerFixture(NOW, {
      trend: subscriptionRunnerFixture(NOW).trend.map((day, index) =>
        index === 6 ? day : { ...day, fiveHour: null, sevenDay: null, worst: null },
      ),
    });
    const host = await render({ ok: true, value: accountLimitsFixture(NOW, { runners: [runner] }) });
    expect(host.querySelector('[data-testid="limits-trend-dots"]')?.getAttribute('d')).toMatch(
      /^M\S+ \S+h0$/,
    );
  });

  it('says a stale window without a reset is old, with no empty time', async () => {
    const runner = subscriptionRunnerFixture(NOW, {
      windows: [limitReadingFixture(NOW, { resetsAt: null, observedAt: inHours(-23) })],
    });
    const host = await render({ ok: true, value: accountLimitsFixture(NOW, { runners: [runner] }) });
    const sub = text(host.querySelector('[data-window="five_hour"] .window__sub'));
    expect(sub).toBe('данные устарели, новых пока нет');
  });

  it('shows a status-only window with no number and the words that Claude gives none', async () => {
    const runner = subscriptionRunnerFixture(NOW, {
      windows: [limitReadingFixture(NOW, { utilization: null, status: 'rejected', resetsAt: inHours(2) })],
    });
    const host = await render({ ok: true, value: accountLimitsFixture(NOW, { runners: [runner] }) });
    const row = host.querySelector('[data-window="five_hour"]');
    expect(row?.getAttribute('data-state')).toBe('status-only');
    expect(text(row?.querySelector('.window__percent'))).toBe('—');
    expect(text(row?.querySelector('.window__sub'))).toContain('процент Claude не сообщает');
    expect(host.querySelector('[data-window="seven_day"]')?.getAttribute('data-state')).toBe('not-limiting');
  });

  it('says a runner below the reporting release must be updated', async () => {
    const runner = subscriptionRunnerFixture(NOW, { reports: false, windows: [], signIn: 'unknown' });
    const host = await render({ ok: true, value: accountLimitsFixture(NOW, { runners: [runner] }) });
    expect(text(host.querySelector('[data-testid="limits-runner-too-old"]'))).toBe(
      'Раннер не сообщает лимиты: обновите его до версии 0.3.0.',
    );
  });

  it('keeps the rule editable when there are no runners', async () => {
    const host = await render({ ok: true, value: accountLimitsFixture(NOW, { runners: [] }) });
    expect(text(host.querySelector('[data-testid="limits-empty"]'))).toContain('Раннеров пока нет');
    expect(host.querySelector('[data-testid="limit-policy"]')).not.toBeNull();
  });

  it('tells a member the page is the owner’s', async () => {
    const host = await render({ ok: false, failure: 'forbidden', retryAfterSeconds: null });
    expect(text(host.querySelector('[data-testid="limits-forbidden"]'))).toContain(
      'Лимиты видит владелец аккаунта',
    );
  });

  it('offers a retry when nothing ever loaded', async () => {
    const host = await render({ ok: false, failure: 'error', retryAfterSeconds: null });
    expect(text(host.querySelector('[data-testid="limits-error"]'))).toContain('Не удалось загрузить лимиты');
  });

  it('lists every active project’s own budget, each opening Team at the budget field (#1547 P1-4)', async () => {
    const host = await render({ ok: true, value: accountLimitsFixture(NOW) }, [
      {
        slug: 'tc',
        repo: 'geeera/tc',
        displayName: 'Team Console',
        routineId: null,
        addedAt: '2026-09-29T00:00:00Z',
        archivedAt: null,
      },
    ]);
    const entries = host.querySelectorAll('[data-testid="limits-project-entry"]');
    expect(entries).toHaveLength(1);
    expect(text(entries[0])).toBe('Team Console');
    expect(entries[0]?.querySelector('a')?.getAttribute('href')).toBe('/settings/projects/tc/team?focus=budget');
  });

  it('shows no projects-budget section without an active project', async () => {
    const host = await render({ ok: true, value: accountLimitsFixture(NOW) });
    expect(host.querySelector('[data-testid="limits-projects-budget"]')).toBeNull();
  });
});
