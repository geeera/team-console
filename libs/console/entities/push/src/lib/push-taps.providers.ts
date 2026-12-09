import { DestroyRef, inject, type EnvironmentProviders } from '@angular/core';
import { provideLazyInitializer } from '@console/shared/platform';

/**
 * Starts `PushTaps` with the app; registered once in the app config. Its own chunk (#1213): a tap in the moment
 * before it is in still opens its target, since ngsw navigates on a tap itself.
 */
export function providePushTaps(): EnvironmentProviders {
  return provideLazyInitializer(async () => {
    const { PushTaps } = await import('./push-taps');
    return () => {
      const stop = inject(PushTaps).start();
      inject(DestroyRef).onDestroy(stop);
    };
  });
}
