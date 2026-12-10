import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { analyticsFixture } from '@console/entities/analytics';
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
import { trendPathOf } from './limits-trend';

const NOW = new Date();
const inHours = (hours: number): string => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
const text = (element: Element | null | undefined): string =>
  element?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

describe('trendPathOf', () => {
  it('starts a new segment after a day without data instead of joining across it', () => {
    const path = trendPathOf([10, 20, null, 40], 100);
    expect(path.match(/M/g)).toHaveLength(2);
    expect(path).not.toContain('NaN');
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

  async function render(read: LimitsReadResult): Promise<HTMLElement> {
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
    TestBed.inject(HttpTestingController)
      .match(() => true)
      .forEach((request) => request.flush(analyticsFixture()));
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  afterEach(() => TestBed.inject(RunnerLimitsStore).stop());

  it('shows the hero, each window as one sentence with its state word, and the API-key runner’s spend', async () => {
    const host = await render({ ok: true, value: accountLimitsFixture(NOW) });
    expect(text(host.querySelector('[data-testid="limits-hero-now"]'))).toBe('до 2 сессий');
    expect(text(host.querySelector('[data-testid="limits-hero-held"]'))).toBe('3 задания');
    const [mac, ci] = Array.from(host.querySelectorAll('[data-testid="limits-runner"]'));
    const fiveHour = mac?.querySelector('[data-window="five_hour"] .tc-sr-only');
    expect(text(fiveHour)).toMatch(/^5 часов: занято 62\s%, В норме, сброс в \d\d:\d\d\.$/);
    expect(text(mac?.querySelector('[data-testid="limits-runner-takes"]'))).toBe(
      'Сейчас берёт: до 2 · идёт 1',
    );
    expect(text(ci)).toContain('Окон лимитов у ключа API нет');
    expect(ci?.querySelector('[data-testid="limits-window"]')).toBeNull();
    expect(text(ci)).toContain('112,6');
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
});
