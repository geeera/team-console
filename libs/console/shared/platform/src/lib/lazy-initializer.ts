import {
  EnvironmentInjector,
  ErrorHandler,
  inject,
  provideEnvironmentInitializer,
  runInInjectionContext,
  type EnvironmentProviders,
} from '@angular/core';
import { RouteChunkRecovery } from './route-chunk-recovery';

/** What a lazily loaded module hands back: run once, in the app's injection context. */
export type LazyStart = () => void;

/**
 * An app initializer whose code is its own chunk (#1213): `load` starts once the first screen has settled
 * (`RouteChunkRecovery.firstScreenSettled`, #1316) and its `start` runs once the chunk is in, so the initial bundle
 * carries only this call. For work that can wait until then, never for the first render; where `isUrgent` says this start
 * cannot wait, the chunk is asked for at once. A chunk that fails to load (one gone after a deploy) is reported, and
 * the app runs without it.
 */
export function provideLazyInitializer(
  load: () => Promise<LazyStart>,
  isUrgent: () => boolean = () => false,
): EnvironmentProviders {
  return provideEnvironmentInitializer(() => {
    const injector = inject(EnvironmentInjector);
    const errors = inject(ErrorHandler);
    const settled = isUrgent() ? Promise.resolve() : inject(RouteChunkRecovery).firstScreenSettled();
    void startLazily(load, settled, injector, errors);
  });
}

async function startLazily(
  load: () => Promise<LazyStart>,
  settled: Promise<void>,
  injector: EnvironmentInjector,
  errors: ErrorHandler,
) {
  try {
    await settled;
    const start = await load();
    runInInjectionContext(injector, start);
  } catch (error: unknown) {
    errors.handleError(error);
  }
}
