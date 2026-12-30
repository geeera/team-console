import {
  ApplicationConfig,
  inject,
  isDevMode,
  provideEnvironmentInitializer,
  provideBrowserGlobalErrorListeners,
  provideZonelessChangeDetection,
} from '@angular/core';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { provideServiceWorker } from '@angular/service-worker';
import { providePushTaps } from '@console/entities/push';
import { provideInstallOffer } from '@console/features/install-app';
import { SkinApplier, ThemeColorSync } from '@console/features/skin-setting';
import { provideRunnerHelp } from '@console/widgets/runner-help';
import { provideConsoleApi } from '@console/shared/api';
import { provideAppConfig } from '@console/shared/config';
import { provideConsoleAppI18n } from '@console/shared/i18n';
import { provideRouteChunkRecovery } from '@console/shared/platform';
import { provideInputModality } from '@console/shared/ui';
import { provideAppUpdates } from './app-updates';
import { appRoutes } from './app.routes';
import { buildInfo } from './build-info';
import { serviceWorkerOptions } from './pwa';
import { provideReaderUpkeep } from './reader-upkeep.providers';

export const appConfig: ApplicationConfig = {
  providers: [
    provideZonelessChangeDetection(),
    provideBrowserGlobalErrorListeners(),
    provideRouter(appRoutes, withComponentInputBinding()),
    provideAppConfig({ name: 'Team Console', ...buildInfo }),
    provideConsoleAppI18n(),
    provideConsoleApi(),
    provideServiceWorker('ngsw-worker.js', serviceWorkerOptions(!isDevMode())),
    // New deploys reach a PWA that is never closed, and a broken worker heals itself (#306).
    provideAppUpdates(),
    // A screen whose chunk did not load (often right after an update) reloads once instead of staying blank (#1316).
    provideRouteChunkRecovery(),
    // Finishes what a change of person could not: push still held, and pages kept in memory from before it.
    provideReaderUpkeep(),
    // A tapped notification opens its item inside the running app too (#36); only Worker-built targets.
    providePushTaps(),
    // The install card's one offer per launch counts screens from the first navigation (#761).
    provideInstallOffer(),
    // The runner help (#1552): reads the runners once the first screen is in, fills the shell's entry, opens once per state.
    provideRunnerHelp(),
    // The device's look follows the Settings choice on <html>; skin-init.js did the first paint (#1179).
    provideEnvironmentInitializer(() => void inject(SkinApplier)),
    // The browser chrome and the iOS status bar take the skin's page colour (#1184).
    provideEnvironmentInitializer(() => void inject(ThemeColorSync)),
    // A route's heading takes focus for screen readers; its ring shows after a key only, never a click (#1423 S8).
    provideInputModality(),
  ],
};
