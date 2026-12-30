import { inject, type EnvironmentProviders } from '@angular/core';
// Eager on purpose: a small class that only reads one stored mark; the rest of push stays in its own chunks.
import { PushHold } from '@console/entities/push';
import { provideLazyInitializer } from '@console/shared/platform';

/**
 * Starts `ReaderUpkeep` with the app, in a chunk of its own; without it push stays held until a later start. While push
 * is held it does not wait for the first screen.
 */
export function provideReaderUpkeep(): EnvironmentProviders {
  return provideLazyInitializer(
    async () => {
      const { ReaderUpkeep } = await import('./reader-upkeep');
      return () => inject(ReaderUpkeep).start();
    },
    () => inject(PushHold).isHeld(),
  );
}
