import { BreakpointObserver } from '@angular/cdk/layout';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus, Component, ErrorHandler } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { provideConsoleI18n } from '@console/shared/i18n';
import { memoryPersistedStateStorage, PERSISTED_STATE_STORAGE } from '@console/shared/persisted-state';
import { of } from 'rxjs';
import { AppShell } from './app-shell';

// The notice chunk cannot load (offline, a stale service-worker cache): every dynamic import of it rejects.
vi.mock('@console/entities/notice', () => {
  throw new Error('chunk failed to load');
});

@Component({ template: '' })
class Blank {}

describe('AppShell when the notice chunk cannot load (#793 slice 5)', () => {
  it('reports the failure, renders without the entry and tries again on the next navigation', async () => {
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
          useValue: { isMatched: () => false, observe: () => of({ matches: false, breakpoints: {} }) },
        },
      ],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(AppShell);
    await fixture.whenStable();
    expect(handleError).not.toHaveBeenCalled();
    await TestBed.inject(Router).navigateByUrl('/needs-you');

    await vi.waitFor(() => expect(handleError).toHaveBeenCalledTimes(1));
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('nav')).not.toBeNull();
    expect(root.querySelector('[data-testid="sidebar-notices"]')).toBeNull();

    await TestBed.inject(Router).navigateByUrl('/overview');
    await vi.waitFor(() => expect(handleError).toHaveBeenCalledTimes(2));
    TestBed.inject(HttpTestingController).match(() => true);
  });
});
