import { ChangeDetectorRef, inject, Pipe, PipeTransform } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { intlLocaleOf, TranslocoService } from '@console/shared/i18n';

const MINUTE_MS = 60_000;

/**
 * "1 ч 12 мин" / "1 hr 12 min": a span of time spoken in hours and whole minutes, never "1:12" (a clock time). Under
 * a minute reads as "0 мин"; a negative or non-finite span gives an empty string. The words are the platform's
 * (`Intl.NumberFormat` units), so no catalogue copy is needed.
 */
export function localDurationOf(ms: number, lang: string): string {
  if (!Number.isFinite(ms) || ms < 0) {
    return '';
  }
  const total = Math.floor(ms / MINUTE_MS);
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  const unit = (value: number, name: 'hour' | 'minute'): string =>
    new Intl.NumberFormat(intlLocaleOf(lang), { style: 'unit', unit: name, unitDisplay: 'short' }).format(
      value,
    );
  if (hours === 0) {
    return unit(minutes, 'minute');
  }
  return minutes === 0 ? unit(hours, 'hour') : `${unit(hours, 'hour')} ${unit(minutes, 'minute')}`;
}

/** `{{ elapsedMs | localDuration }}` in the active language. */
@Pipe({ name: 'localDuration', pure: false })
export class LocalDurationPipe implements PipeTransform {
  private readonly transloco = inject(TranslocoService);

  constructor() {
    const changes = inject(ChangeDetectorRef);
    this.transloco.langChanges$.pipe(takeUntilDestroyed()).subscribe(() => changes.markForCheck());
  }

  transform(value: number | null | undefined): string {
    return value === null || value === undefined
      ? ''
      : localDurationOf(value, this.transloco.getActiveLang());
  }
}
