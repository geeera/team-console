import { BreakpointObserver } from '@angular/cdk/layout';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus, Component, ErrorHandler } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideConsoleI18n } from '@console/shared/i18n';
import { LAZY_CHUNK_FAILURE } from '@console/shared/ui';
import { memoryPersistedStateStorage, PERSISTED_STATE_STORAGE } from '@console/shared/persisted-state';
import { RouteChunkRecovery } from '@console/shared/platform';
import { of } from 'rxjs';
import { AppShell } from './app-shell';

// The projects sheet's chunk cannot load (offline, a stale service-worker cache): every dynamic import of it rejects.
vi.mock('./projects-sheet', () => {
  throw new Error('chunk failed to load');
});

@Component({ template: '' })
class Blank {}

describe('AppShell when the projects sheet chunk cannot load (#1423 S9b)', () => {
  it('reports the failure, hands it to the chunk recovery and keeps the switch pressable (#1519)', async () => {
    const handleError = vi.fn();
    await TestBed.configureTestingModule({
      imports: [AppShell],
      providers: [
        provideRouter([{ path: '**', component: Blank }]),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideConsoleI18n(),
        { provide: PERSISTED_STATE_STORAGE, useValue: memoryPersistedStateStorage(null) },
        { provide: ErrorHandler, useValue: { handleError } },
        {
          provide: BreakpointObserver,
          // The phone: the tablet query matches, so the shell draws the top bar and its switch.
          useValue: { isMatched: () => true, observe: () => of({ matches: true, breakpoints: {} }) },
        },
      ],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const lazyChunkFailed = vi
      .spyOn(TestBed.inject(RouteChunkRecovery), 'lazyChunkFailed')
      .mockImplementation(() => undefined);
    const fixture = TestBed.createComponent(AppShell);
    await fixture.whenStable();
    const switcher = (fixture.nativeElement as HTMLElement).querySelector(
      '.shell__switch',
    ) as HTMLButtonElement;
    // Vitest wraps the factory's throw in its own error, so the spec counts the reports each tap adds.
    const before = handleError.mock.calls.length;

    switcher.click();
    await vi.waitFor(() => expect(handleError.mock.calls.length).toBe(before + 1));
    expect(lazyChunkFailed).toHaveBeenCalledExactlyOnceWith(handleError.mock.calls[before]?.[0]);
    // Not stuck «opening»: the next tap tries the chunk again.
    switcher.click();
    await vi.waitFor(() => expect(handleError.mock.calls.length).toBe(before + 2));
    expect(document.querySelector('tc-projects-sheet')).toBeNull();
    // The bars' «Ещё» below the shell reach the same recovery through the kit's token.
    expect(fixture.debugElement.injector.get(LAZY_CHUNK_FAILURE)).toBe(TestBed.inject(RouteChunkRecovery));
    TestBed.inject(HttpTestingController).match(() => true);
  });
});
