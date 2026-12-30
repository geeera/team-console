import { DOCUMENT } from '@angular/common';
import {
  EnvironmentProviders,
  ErrorHandler,
  inject,
  isDevMode,
  provideAppInitializer,
  provideEnvironmentInitializer,
  Type,
} from '@angular/core';
import {
  provideTransloco,
  provideTranslocoTranspiler,
  TranslocoLoader,
  TranslocoService,
} from '@jsverse/transloco';
import { catchError, of, tap, type Observable } from 'rxjs';
import { ConsoleTranspiler } from './console-transpiler';
import { CONSOLE_LANGS, ConsoleLang, DEFAULT_LANG } from './languages';

// The Transloco setup every entry shares. It imports no loader, so an entry pulls in only the catalogue loader it
// names: the design renderer must not reach the lazy catalogue chunks (#780).

/** Keeps `<html lang>` in step with the active language so screen readers switch voice. */
function syncDocumentLang(): void {
  const document = inject(DOCUMENT);
  const transloco = inject(TranslocoService);
  transloco.langChanges$.subscribe((lang) => {
    document.documentElement.lang = lang;
  });
}

export function consoleI18n(
  loader: Type<TranslocoLoader>,
  startLang: () => ConsoleLang,
): EnvironmentProviders[] {
  return [
    ...provideTransloco({
      config: {
        availableLangs: [...CONSOLE_LANGS],
        defaultLang: DEFAULT_LANG,
        fallbackLang: DEFAULT_LANG,
        reRenderOnLangChange: true,
        prodMode: !isDevMode(),
        missingHandler: { logMissingKey: isDevMode(), useFallbackTranslation: true, allowEmpty: false },
      },
      loader,
    }),
    // After Transloco's own, which it replaces.
    provideTranslocoTranspiler(ConsoleTranspiler),
    provideEnvironmentInitializer(syncDocumentLang),
    provideAppInitializer(() => startIn(startLang())),
  ];
}

/**
 * Before the first render: the dictionary loads first, then the language is set, so the first paint is already in
 * `lang` — no flash of keys or of the other one. A dictionary that cannot load falls back to the reference copy; if
 * that cannot load either (a chunk gone after a deploy), the app still starts, so the update flow (#306) can heal it,
 * rather than a blank page that nothing reloads.
 */
function startIn(lang: ConsoleLang): Observable<unknown> {
  const transloco = inject(TranslocoService);
  const errors = inject(ErrorHandler);
  return transloco.load(lang).pipe(
    tap(() => transloco.setActiveLang(lang)),
    catchError((error: unknown) => {
      console.warn(`i18n: could not load "${lang}"; starting in "${DEFAULT_LANG}"`, error);
      return transloco.load(DEFAULT_LANG).pipe(
        tap(() => transloco.setActiveLang(DEFAULT_LANG)),
        catchError((fallbackError: unknown) => {
          // No dictionary at all (the reference copy's own chunk is gone too): worth reporting, not just a
          // console line, since the app then starts with every key raw (#306 heals it on the next deploy).
          errors.handleError(fallbackError);
          return of(null);
        }),
      );
    }),
  );
}
