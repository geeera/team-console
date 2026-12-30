import { ErrorHandler, inject, InjectionToken } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { provideLazyInitializer } from './lazy-initializer';

const STARTED = new InjectionToken<string[]>('STARTED', { providedIn: 'root', factory: () => [] });

describe('provideLazyInitializer', () => {
  it('asks for no file before the first screen has opened (#1316)', async () => {
    const load = vi.fn(() => Promise.resolve(() => undefined));
    TestBed.configureTestingModule({ providers: [provideLazyInitializer(load)] });
    const router = TestBed.inject(Router);
    await new Promise((resolve) => setTimeout(resolve));
    expect(load).not.toHaveBeenCalled();

    await router.navigateByUrl('/');

    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  });

  it('asks at once where the start cannot wait', async () => {
    const load = vi.fn(() => Promise.resolve(() => undefined));
    TestBed.configureTestingModule({ providers: [provideLazyInitializer(load, () => true)] });
    TestBed.inject(Router);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  });

  it('runs the loaded start in the app injection context once the module is in', async () => {
    let resolveLoad: (start: () => void) => void = () => undefined;
    const loaded = new Promise<() => void>((resolve) => (resolveLoad = resolve));
    TestBed.configureTestingModule({ providers: [provideLazyInitializer(() => loaded)] });
    const started = TestBed.inject(STARTED);

    expect(started).toEqual([]);
    await TestBed.inject(Router).navigateByUrl('/');
    expect(started).toEqual([]);
    resolveLoad(() => inject(STARTED).push('started'));

    await vi.waitFor(() => expect(started).toEqual(['started']));
  });

  it('reports a module that fails to load instead of throwing into bootstrap', async () => {
    const failure = new Error('chunk gone');
    const handleError = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        { provide: ErrorHandler, useValue: { handleError } },
        provideLazyInitializer(() => Promise.reject(failure)),
      ],
    });
    await TestBed.inject(Router).navigateByUrl('/');
    await new Promise((resolve) => setTimeout(resolve));

    expect(handleError).toHaveBeenCalledWith(failure);
  });

  it('reports a start that throws', async () => {
    const failure = new Error('start failed');
    const handleError = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        { provide: ErrorHandler, useValue: { handleError } },
        provideLazyInitializer(() =>
          Promise.resolve(() => {
            throw failure;
          }),
        ),
      ],
    });
    await TestBed.inject(Router).navigateByUrl('/');
    await new Promise((resolve) => setTimeout(resolve));

    expect(handleError).toHaveBeenCalledWith(failure);
  });
});
