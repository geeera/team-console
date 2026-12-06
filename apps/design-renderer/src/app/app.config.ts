import {
  type ApplicationConfig,
  provideBrowserGlobalErrorListeners,
  provideZonelessChangeDetection,
} from '@angular/core';
import { provideConsoleRendererI18n } from '@console/shared/i18n';
import { provideRefusingHttp } from './refusing-http';

// No router, no API, no storage, no service worker: the kit, its copy and the message channel only.
export const rendererConfig: ApplicationConfig = {
  providers: [
    provideZonelessChangeDetection(),
    provideBrowserGlobalErrorListeners(),
    provideConsoleRendererI18n(),
    ...provideRefusingHttp(),
  ],
};
