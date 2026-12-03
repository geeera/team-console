import {
  isLanguage,
  LANGUAGE_INFO,
  LANGUAGES,
  languageOfTag,
  REFERENCE_LANGUAGE,
  type Language,
} from '@shared/contracts';

/** Every language of the product (#782: one list in `@shared/contracts`); Russian is the reference copy (ADR 0002). */
export const CONSOLE_LANGS = LANGUAGES;

export type ConsoleLang = Language;

/** The reference copy: Transloco's fallback for a missing key, and Storybook's starting language. */
export const DEFAULT_LANG: ConsoleLang = REFERENCE_LANGUAGE;

/** What a device whose language the console does not speak gets on first launch (#4). */
export const FOREIGN_DEVICE_LANG: ConsoleLang = 'en';

export const isConsoleLang: (value: unknown) => value is ConsoleLang = isLanguage;

/** The language's own name, for the picker. */
export function nativeNameOf(lang: ConsoleLang): string {
  return LANGUAGE_INFO[lang].nativeName;
}

/**
 * The language a first launch starts in: the device's own (its first preferred language, `navigator.languages[0]`)
 * when the console speaks it in any region (`ru-UA`, `en-US`), English for anything else (#4).
 */
export function deviceLangOf(languages: readonly string[]): ConsoleLang {
  return languageOfTag(languages[0]) ?? FOREIGN_DEVICE_LANG;
}

/** The `Intl` locale for a console language; anything else is handed to `Intl` as it is. */
export function intlLocaleOf(lang: string): string {
  return isConsoleLang(lang) ? LANGUAGE_INFO[lang].intlLocale : lang;
}
