import { inject, type EnvironmentProviders } from '@angular/core';
import { provideLazyInitializer } from '@console/shared/platform';

/**
 * Starts counting screens with the app, so the landing screen is the first one the router reaches. The offer is its
 * own chunk (#1213): created a moment after bootstrap, it takes the screen the router is already on as the landing one.
 */
export function provideInstallOffer(): EnvironmentProviders {
  return provideLazyInitializer(async () => {
    const { InstallOffer } = await import('./install-offer');
    return () => void inject(InstallOffer);
  });
}
