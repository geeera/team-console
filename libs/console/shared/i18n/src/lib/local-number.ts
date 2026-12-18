import { Pipe, PipeTransform } from '@angular/core';
import { intlLocaleOf } from './languages';
import { LocalisedPipe } from './localised-pipe';

// Apart from `local-time.ts` (#1524): the shell counts with these on its first screen, and a bundler chunk holds
// whole modules, so the date and currency formatters only lazy screens use would ride along into the initial bundle.

/**
 * "1 234" / "1,234" — a count in the active language. Not for issue numbers or versions, which are identifiers
 * (`#1234`), not quantities. A non-finite value gives an empty string rather than "NaN".
 */
export function localNumberOf(value: number, lang: string): string {
  return Number.isFinite(value) ? new Intl.NumberFormat(intlLocaleOf(lang)).format(value) : '';
}

/** `{{ count | localNumber }}` in the active language. */
@Pipe({ name: 'localNumber', pure: false })
export class LocalNumberPipe extends LocalisedPipe implements PipeTransform {
  transform(value: number | null | undefined): string {
    return value === null || value === undefined ? '' : localNumberOf(value, this.transloco.getActiveLang());
  }
}
