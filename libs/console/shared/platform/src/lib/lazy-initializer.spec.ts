import { EnvironmentInjector, ErrorHandler, inject, InjectionToken } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideLazyInitializer } from './lazy-initializer';

const STARTED = new InjectionToken<string[]>('STARTED', { providedIn: 'root', factory: () => [] });

describe('provideLazyInitializer', () => {
  it('runs the loaded start in the app injection context once the module is in', async () => {
    let resolveLoad: (start: () => void) => void = () => undefined;
    const loaded = new Promise<() => void>((resolve) => (resolveLoad = resolve));
    TestBed.configureTestingModule({ providers: [provideLazyInitializer(() => loaded)] });
    const started = TestBed.inject(STARTED);

    expect(started).toEqual([]);
    resolveLoad(() => inject(STARTED).push('started'));
    await loaded;
    await Promise.resolve();

    expect(started).toEqual(['started']);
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
    TestBed.inject(EnvironmentInjector);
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
    TestBed.inject(EnvironmentInjector);
    await new Promise((resolve) => setTimeout(resolve));

    expect(handleError).toHaveBeenCalledWith(failure);
  });
});
