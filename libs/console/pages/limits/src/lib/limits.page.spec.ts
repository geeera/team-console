import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { analyticsFixture } from '@console/entities/analytics';
import { RunnersStore } from '@console/entities/runner';
import { accountLimitsFixture, RunnerLimitsApi } from '@console/entities/runner-limits';
import { provideConsoleI18n } from '@console/shared/i18n';
import { LimitsPage } from './limits.page';

const NOW = new Date();

describe('LimitsPage', () => {
  async function render(runners: { status: string; account: { id: string } | null }) {
    const get = vi.fn(async () => ({ ok: true as const, value: accountLimitsFixture(NOW) }));
    TestBed.configureTestingModule({
      providers: [
        provideConsoleI18n(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: RunnerLimitsApi, useValue: { get, savePolicy: vi.fn() } },
        {
          provide: RunnersStore,
          useValue: {
            ready: async () => undefined,
            load: async () => undefined,
            status: signal(runners.status),
            account: signal(runners.account),
          },
        },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(LimitsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    TestBed.inject(HttpTestingController)
      .match(() => true)
      .forEach((request) => request.flush(analyticsFixture()));
    await fixture.whenStable();
    fixture.detectChanges();
    return { host: fixture.nativeElement as HTMLElement, get, fixture };
  }

  afterEach(() => TestBed.resetTestingModule());

  it('reads the limits of the account the caller owns', async () => {
    const { host, get, fixture } = await render({ status: 'ready', account: { id: 'acc-1' } });
    expect(get).toHaveBeenCalledWith('acc-1');
    expect(host.querySelector('[data-testid="limits-hero"]')).not.toBeNull();
    await expect(fixture.componentInstance.canLeave()).resolves.toBe(true);
  });

  it('tells a member the page is the owner’s without reading anything', async () => {
    const { host, get } = await render({ status: 'forbidden', account: null });
    expect(get).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="limits-forbidden"]')).not.toBeNull();
  });
});
