import { EnvironmentProviders } from '@angular/core';
import { consoleI18n } from './i18n-core';
import { KitCopyLoader } from './kit-copy-loader';
import { DEFAULT_LANG } from './languages';

/**
 * The design renderer (#780): the kit's own copy only, inline (`KitCopyLoader`), starting in the reference language
 * and never reading the device's stored choice. It runs at an opaque origin with no storage and no network, and the
 * console tells it the language with each render.
 */
export function provideConsoleRendererI18n(): EnvironmentProviders[] {
  return consoleI18n(KitCopyLoader, () => DEFAULT_LANG);
}
