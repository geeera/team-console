import { ApplicationInitStatus, Component, ErrorHandler, type Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import { Button } from '../button/button';
import { LAZY_CHUNK_FAILURE } from '../lazy-chunk/lazy-chunk-failure';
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

/** A bar too narrow for both actions, so «Ещё» shows; answers its button. */
async function narrowBar(providers: Provider[]): Promise<HTMLButtonElement> {
  TestBed.configureTestingModule({ imports: [Host], providers: [provideConsoleI18n(), ...providers] });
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
  return more;
}

describe('ActionBar when the «Ещё» menu chunk cannot load (#1423 S9b)', () => {
  it('reports the failure, hands it to the app’s chunk recovery and keeps «Ещё» pressable (#1519)', async () => {
    const handleError = vi.fn();
    const lazyChunkFailed = vi.fn();
    const more = await narrowBar([
      { provide: ErrorHandler, useValue: { handleError } },
      { provide: LAZY_CHUNK_FAILURE, useValue: { lazyChunkFailed } },
    ]);

    more.click();
    await vi.waitFor(() => expect(handleError).toHaveBeenCalledTimes(1));
    // The same error, so the recovery can tell a chunk that did not load from anything else.
    expect(lazyChunkFailed).toHaveBeenCalledExactlyOnceWith(handleError.mock.calls[0]?.[0]);
    await vi.waitFor(() => expect(more.getAttribute('aria-expanded')).toBe('false'));
    more.click();
    await vi.waitFor(() => expect(handleError).toHaveBeenCalledTimes(2));
    expect(lazyChunkFailed).toHaveBeenCalledTimes(2);
  });

  it('still reports the failure where the app provides no recovery', async () => {
    const handleError = vi.fn();
    const more = await narrowBar([{ provide: ErrorHandler, useValue: { handleError } }]);

    more.click();

    await vi.waitFor(() => expect(handleError).toHaveBeenCalledTimes(1));
  });
});
