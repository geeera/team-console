import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { AnalyticsTable } from './analytics-table';

/** jsdom lays nothing out: the widths the browser would measure are given by hand. */
function widths(host: HTMLElement, scrollWidth: number, clientWidth: number): void {
  Object.defineProperty(host, 'scrollWidth', { configurable: true, value: scrollWidth });
  Object.defineProperty(host, 'clientWidth', { configurable: true, value: clientWidth });
}

async function settle(fixture: ComponentFixture<AnalyticsTable>): Promise<void> {
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
}

async function mounted(scrollWidth: number, clientWidth: number) {
  const fixture = TestBed.createComponent(AnalyticsTable);
  fixture.componentRef.setInput('caption', 'Spend by day');
  fixture.componentRef.setInput('rows', [{ head: 'Mon', cells: ['$4'] }]);
  const host = fixture.nativeElement as HTMLElement;
  widths(host, scrollWidth, clientWidth);
  await settle(fixture);
  return { fixture, host };
}

async function rendered(scrollWidth: number, clientWidth: number): Promise<HTMLElement> {
  return (await mounted(scrollWidth, clientWidth)).host;
}

describe('AnalyticsTable', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('is a focusable region named by its caption when it scrolls sideways', async () => {
    const host = await rendered(900, 300);
    expect(host.getAttribute('tabindex')).toBe('0');
    expect(host.getAttribute('role')).toBe('region');
    expect(host.getAttribute('aria-label')).toBe('Spend by day');
  });

  it('adds no tab stop when it fits', async () => {
    const host = await rendered(300, 300);
    expect(host.hasAttribute('tabindex')).toBe(false);
    expect(host.hasAttribute('role')).toBe(false);
    expect(host.hasAttribute('aria-label')).toBe(false);
  });

  it('measures again when new rows widen it with no resize (#1221)', async () => {
    const { fixture, host } = await mounted(300, 300);
    widths(host, 900, 300);
    fixture.componentRef.setInput('rows', [{ head: 'Mon', cells: ['$4', '$12', '$40', '$400'] }]);
    await settle(fixture);
    expect(host.getAttribute('tabindex')).toBe('0');
  });
});
