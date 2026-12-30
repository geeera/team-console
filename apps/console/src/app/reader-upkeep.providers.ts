import { DestroyRef, inject, type EnvironmentProviders } from '@angular/core';
import { provideLazyInitializer } from '@console/shared/platform';

/** Starts `ReaderUpkeep` with the app, in a chunk of its own; without it push stays held until a later start. */
export function provideReaderUpkeep(): EnvironmentProviders {
  return provideLazyInitializer(async () => {
    const { ReaderUpkeep } = await import('./reader-upkeep');
    return () => inject(DestroyRef).onDestroy(inject(ReaderUpkeep).start());
  });
}
