import { EnvironmentProviders, inject } from '@angular/core';
import { consoleI18n } from './i18n-core';
import { ConsoleLanguage } from './language-preference';
import { DEFAULT_LANG } from './languages';
import { LazyTranslationLoader } from './lazy-translation-loader';
import { StaticTranslationLoader } from './static-translation-loader';

/**
 * The app (#4, #433): starts in the language stored on this device, else the device's own; every catalogue is a lazy
 * chunk. The app must call this, never `provideConsoleI18n()` — `initial-bundle.spec.ts` checks it.
 */
export function provideConsoleAppI18n(): EnvironmentProviders[] {
  return consoleI18n(LazyTranslationLoader, () => inject(ConsoleLanguage).initial());
}

/**
 * Specs and Storybook: always the Russian reference copy, whatever the runner's locale or an earlier spec stored,
 * and inline, so it is there synchronously.
 */
export function provideConsoleI18n(): EnvironmentProviders[] {
  return consoleI18n(StaticTranslationLoader, () => DEFAULT_LANG);
}
