import { ApplicationInitStatus, Component, ErrorHandler } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import { Button } from '../button/button';
import { ActionBar, ActionBarItem } from './action-bar';

// «Ещё»'s menu chunk cannot load (offline, a stale service-worker cache): every dynamic import of it rejects.
vi.mock('./action-bar-menu', () => {
  throw new Error('chunk failed to load');
});

@Component({
  imports: [ActionBar, ActionBarItem, Button],
  template: `
    <tc-action-bar>
      <button tc-button type="button" tcAction="Export">Export</button>
      <button tc-button type="button" tcAction="Create" tcActionPinned>Create</button>
    </tc-action-bar>
  `,
})
class Host {}

describe('ActionBar when the «Ещё» menu chunk cannot load (#1423 S9b)', () => {
  it('reports the failure and keeps «Ещё» pressable for another try', async () => {
    const handleError = vi.fn();
    TestBed.configureTestingModule({
      imports: [Host],
      providers: [provideConsoleI18n(), { provide: ErrorHandler, useValue: { handleError } }],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(Host);
    const root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    const bar = root.querySelector('tc-action-bar') as HTMLElement;
    Object.defineProperty(bar, 'clientWidth', { configurable: true, value: 150 });
    bar.querySelectorAll<HTMLElement>('button').forEach((button) => {
      button.getBoundingClientRect = () =>
        ({ width: button.dataset['testid'] === 'action-bar-more' ? 40 : 100 }) as DOMRect;
    });
    await fixture.whenStable();
    fixture.debugElement.query((node) => node.name === 'tc-action-bar').componentInstance.measure();
    fixture.detectChanges();
    const more = root.querySelector('[data-testid="action-bar-more"]') as HTMLButtonElement;
    expect(more.style.display).not.toBe('none');

    more.click();
    await vi.waitFor(() => expect(handleError).toHaveBeenCalledTimes(1));
    await fixture.whenStable();
    expect(more.getAttribute('aria-expanded')).toBe('false');
    more.click();
    await vi.waitFor(() => expect(handleError).toHaveBeenCalledTimes(2));
  });
});
