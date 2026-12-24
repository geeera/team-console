import { Pipe, PipeTransform } from '@angular/core';
import { intlLocaleOf } from './languages';
import { LocalisedPipe } from './localised-pipe';

const UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const;

/**
 * "1,4 МБ" / "1.4 MB": a file's size in decimal units, as file managers and the limits count them; whole numbers from
 * 10 up. An invalid size gives an empty string, as `localNumberOf` does.
 */
export function localSizeOf(bytes: number, lang: string): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '';
  }
  let value = bytes;
  let step = 0;
  // 999.5 would round up to "1 000 kB", so the unit changes a little before the full thousand.
  while (value >= 999.5 && step < UNITS.length - 1) {
    value /= 1000;
    step += 1;
  }
  return new Intl.NumberFormat(intlLocaleOf(lang), {
    style: 'unit',
    unit: UNITS[step] ?? 'byte',
    unitDisplay: 'short',
    maximumFractionDigits: step === 0 || value >= 10 ? 0 : 1,
  }).format(value);
}

/** `{{ file.sizeBytes | localSize }}` in the active language. */
@Pipe({ name: 'localSize', pure: false })
export class LocalSizePipe extends LocalisedPipe implements PipeTransform {
  transform(value: number | null | undefined): string {
    return value === null || value === undefined ? '' : localSizeOf(value, this.transloco.getActiveLang());
  }
}
