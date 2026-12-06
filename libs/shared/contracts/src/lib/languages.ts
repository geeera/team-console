/**
 * The one list of languages the product speaks (#782). The console catalogue, push copy, team summaries and the
 * owner-request comment all derive from it, so adding a language is one entry here plus the copy each typed table
 * then demands — the compiler and the parity specs name what is missing. Russian is the reference copy.
 */
export const LANGUAGES = ['ru', 'en', 'uk', 'de', 'es', 'pl', 'pt-BR'] as const;

export type Language = (typeof LANGUAGES)[number];

/** The reference copy: every other language is checked against it, and it is the runtime fallback. */
export const REFERENCE_LANGUAGE: Language = 'ru';

export interface LanguageInfo {
  /** The language's own name, as the picker shows it. */
  readonly nativeName: string;
  /** The `Intl` locale dates, numbers and plurals are formatted in. */
  readonly intlLocale: string;
}

export const LANGUAGE_INFO: Readonly<Record<Language, LanguageInfo>> = {
  ru: { nativeName: 'Русский', intlLocale: 'ru-RU' },
  en: { nativeName: 'English', intlLocale: 'en-GB' },
  uk: { nativeName: 'Українська', intlLocale: 'uk-UA' },
  de: { nativeName: 'Deutsch', intlLocale: 'de-DE' },
  es: { nativeName: 'Español', intlLocale: 'es-ES' },
  pl: { nativeName: 'Polski', intlLocale: 'pl-PL' },
  'pt-BR': { nativeName: 'Português', intlLocale: 'pt-BR' },
};

export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && (LANGUAGES as readonly string[]).includes(value);
}

/**
 * The shipped language a BCP-47 tag stands for: the tag itself (`pt-BR`, case-insensitive), else any region of its
 * primary language (`ru-UA` → `ru`). Undefined when the product does not speak it.
 */
export function languageOfTag(tag: string | undefined): Language | undefined {
  if (tag === undefined) {
    return undefined;
  }
  const lower = tag.toLowerCase();
  const exact = LANGUAGES.find((language) => language.toLowerCase() === lower);
  if (exact !== undefined) {
    return exact;
  }
  const primary = lower.split('-')[0];
  return LANGUAGES.find((language) => language.toLowerCase().split('-')[0] === primary);
}
