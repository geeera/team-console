import { computed, inject, Injectable, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { intlLocaleOf, localDayOf, localTimeOf, pluralKeyOf, TranslocoService } from '@console/shared/i18n';
import type { LimitStatus, LimitWindow } from '@shared/contracts';
import { resetWordingOf, type LimitWindowRow } from './runner-limits.model';

/** The words of «Лимиты» in the active language: reset times, percentages, ages, window and state names. */
export interface LimitsWords {
  readonly lang: string;
  t(key: string, params?: Record<string, unknown>): string;
  plural(key: string, n: number, params?: Record<string, unknown>): string;
  /** «сброс в 18:00», «сброс пн в 09:00», «сброс 12 декабря в 09:00»; an unknown reset says so. */
  reset(at: string | null, now: Date): string;
  /** «62 %» in the language's own form. */
  percent(whole: number): string;
  time(at: string): string;
  /** «12 мин назад», «вчера»: a relative age, never «только что» past a minute. */
  age(at: string, now: Date): string;
  window(window: LimitWindow): string;
  status(row: Pick<LimitWindowRow, 'state' | 'status'>): string;
}

const MINUTE_MS = 60_000;

function statusKeyOf(row: Pick<LimitWindowRow, 'state' | 'status'>): string {
  if (row.state === 'stale') {
    return 'limits.status.stale';
  }
  if (row.state === 'unknown' || row.state === 'not-limiting' || row.status === null) {
    return 'limits.status.unknown';
  }
  const statuses: Readonly<Record<LimitStatus, string>> = {
    allowed: 'limits.status.allowed',
    allowed_warning: 'limits.status.allowed_warning',
    rejected: 'limits.status.rejected',
  };
  return statuses[row.status];
}

export function limitsWordsOf(transloco: TranslocoService, lang: string): LimitsWords {
  const locale = intlLocaleOf(lang);
  const t = (key: string, params?: Record<string, unknown>): string => transloco.translate(key, params, lang);
  const time = (at: string): string => localTimeOf(at, lang);
  return {
    lang,
    t,
    plural: (key, n, params) => t(pluralKeyOf(key, lang, n), { n, ...params }),
    reset(at, now) {
      if (at === null) {
        return t('limits.reset.unknown');
      }
      const wording = resetWordingOf(at, now);
      if (wording === 'today') {
        return t('limits.reset.today', { time: time(at) });
      }
      const day =
        wording === 'weekday'
          ? new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(new Date(at))
          : localDayOf(at, lang);
      return t('limits.reset.day', { day, time: time(at) });
    },
    percent: (whole) => new Intl.NumberFormat(locale, { style: 'percent' }).format(whole / 100),
    time,
    age(at, now) {
      const minutes = Math.max(1, Math.round((now.getTime() - Date.parse(at)) / MINUTE_MS));
      const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' });
      if (minutes < 60) {
        return format.format(-minutes, 'minute');
      }
      const hours = Math.round(minutes / 60);
      return hours < 24 ? format.format(-hours, 'hour') : format.format(-Math.round(hours / 24), 'day');
    },
    window: (window) => t(`limits.window.${window}`),
    status: (row) => t(statusKeyOf(row)),
  };
}

/** `LimitsWords` that follow the language switch, for a component's templates. */
@Injectable({ providedIn: 'root' })
export class LimitsFormat {
  private readonly transloco = inject(TranslocoService);
  private readonly lang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });

  readonly words: Signal<LimitsWords> = computed(() => limitsWordsOf(this.transloco, this.lang()));
}
