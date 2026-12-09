import {
  EnvironmentInjector,
  ErrorHandler,
  inject,
  provideEnvironmentInitializer,
  runInInjectionContext,
  type EnvironmentProviders,
} from '@angular/core';

/** What a lazily loaded module hands back: run once, in the app's injection context. */
export type LazyStart = () => void;

/**
 * An app initializer whose code is its own chunk (#1213): `load` starts with the app and its `start` runs once the
 * chunk is in, so the initial bundle carries only this call. For work that can wait a moment after bootstrap, never
 * for the first render. A chunk that fails to load (one gone after a deploy) is reported, and the app runs without it.
 */
export function provideLazyInitializer(load: () => Promise<LazyStart>): EnvironmentProviders {
  return provideEnvironmentInitializer(() => {
    const injector = inject(EnvironmentInjector);
    const errors = inject(ErrorHandler);
    void startLazily(load, injector, errors);
  });
}

async function startLazily(
  load: () => Promise<LazyStart>,
  injector: EnvironmentInjector,
  errors: ErrorHandler,
) {
  try {
    const start = await load();
    runInInjectionContext(injector, start);
  } catch (error: unknown) {
    errors.handleError(error);
  }
}
