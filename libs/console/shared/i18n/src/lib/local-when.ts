import { Pipe, PipeTransform } from '@angular/core';
import { localDayOf, localDaysBetween, localTimeOf } from './local-time';
import { LocalisedPipe } from './localised-pipe';

/** «сегодня в 14:05», «вчера в 23:10», «24 декабря в 14:05»: one moment reads the same wherever it is named. */
export function localWhenOf(
  at: string,
  lang: string,
  translate: (key: string, params: Record<string, string>) => string,
): string {
  const time = localTimeOf(at, lang);
  const days = localDaysBetween(Date.now(), at);
  if (days === 0 || days === -1) {
    return translate(days === 0 ? 'when.today' : 'when.yesterday', { time });
  }
  return translate('when.day', { day: localDayOf(at, lang), time });
}

/** `{{ finishedAt | localWhen }}` in the active language. */
@Pipe({ name: 'localWhen', pure: false })
export class LocalWhenPipe extends LocalisedPipe implements PipeTransform {
  transform(at: string): string {
    return localWhenOf(at, this.transloco.getActiveLang(), (key, params) =>
      this.transloco.translate(key, params),
    );
  }
}
