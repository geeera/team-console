import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
  type TestRequest,
} from '@angular/common/http/testing';
import { ApplicationInitStatus, Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideConsoleI18n, TranslocoService } from '@console/shared/i18n';
import { firstValueFrom } from 'rxjs';
import { costFixture } from './cost.fixture';
import { CostBreakdown } from './cost-breakdown';
import { CostLoader } from './cost-loader';

@Component({
  imports: [CostBreakdown],
  providers: [CostLoader],
  template: `<tc-cost-breakdown slug="acme" />`,
})
class Host {
  readonly loader = inject(CostLoader);
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    TestBed.tick();
  }
}

describe('CostBreakdown', () => {
  let http: HttpTestingController;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), provideConsoleI18n(), provideRouter([])],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const transloco = TestBed.inject(TranslocoService);
    await firstValueFrom(transloco.load('ru'));
    transloco.setActiveLang('ru');
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    document.body.replaceChildren();
  });

  const render = () => {
    const fixture = TestBed.createComponent(Host);
    const root = fixture.nativeElement as HTMLElement;
    document.body.append(root);
    const find = (id: string): HTMLElement | null => root.querySelector(`[data-testid="${id}"]`);
    return { root, find, loader: fixture.componentInstance.loader };
  };
  const ask = (): TestRequest => http.expectOne((r) => r.url === '/api/v1/projects/acme/cost');
  const load = (loader: CostLoader, item = 7): void => void loader.load('acme', { kind: 'item', item });

  it('shows the figure with a closed breakdown and speaks «≈» as a word', async () => {
    const { find, loader } = render();
    load(loader);
    await settle();
    expect(find('cost-loading')).not.toBeNull();
    ask().flush(costFixture());
    await settle();
    const value = find('cost-value');
    expect(value?.querySelector('[aria-hidden="true"]')?.textContent).toBe('≈');
    expect(value?.querySelector('.tc-sr-only')?.textContent).toBe('примерно');
    expect((find('cost-details') as HTMLDetailsElement).open).toBe(false);
    expect(find('cost-stages')?.querySelectorAll('[data-stage]')).toHaveLength(5);
    expect(find('cost-top')).toBeNull();
  });

  it('retries a failure, moves focus to the figure and keeps figures through a failed refresh', async () => {
    const { find, loader } = render();
    load(loader);
    await settle();
    ask().flush(null, { status: 500, statusText: 'x' });
    await settle();
    const retry = find('cost-retry') as HTMLButtonElement;
    retry.focus();
    retry.click();
    await settle();
    ask().flush(costFixture());
    await settle();
    expect(find('cost-error')).toBeNull();
    expect(document.activeElement).toBe(find('cost-value'));

    load(loader);
    await settle();
    ask().flush(null, { status: 500, statusText: 'x' });
    await settle();
    expect(find('cost-value')).not.toBeNull();
  });

  it('shows nothing on a refusal and ignores the answer of the task left behind', async () => {
    const { root, loader, find } = render();
    load(loader, 7);
    await settle();
    const left = ask();
    load(loader, 8);
    await settle();
    ask().flush(costFixture({ usd: 1, pricing: 'api' }, { limit: null }));
    left.flush(costFixture({ usd: 99, pricing: 'api' }, { limit: null }));
    await settle();
    expect(find('cost-value')?.textContent).toContain('1');
    expect(find('cost-value')?.textContent).not.toContain('99');

    load(loader, 9);
    await settle();
    ask().flush(null, { status: 403, statusText: 'x' });
    await settle();
    expect(root.textContent?.trim()).toBe('');
  });

  it('links a sprint’s dearest tasks and its spend in Analytics', async () => {
    const { find, loader } = render();
    void loader.load('acme', { kind: 'sprint', sprint: 3 });
    await settle();
    ask().flush(
      costFixture(
        {},
        {
          sprint: { tasks: 2, top: [{ number: 7, key: 'AC-7', title: '<b>Login</b>', usd: 9, missing: 1 }] },
        },
      ),
    );
    await settle();
    const task = find('cost-top')?.querySelector('a');
    expect(task?.getAttribute('href')).toBe('/p/acme/t/7');
    expect(task?.textContent).toContain('<b>Login</b>');
    expect(task?.textContent).toContain('не меньше');
    expect(find('cost-analytics')?.getAttribute('href')).toBe('/analytics?range=sprint&project=acme');
  });
});
