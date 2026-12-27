import { computed, inject, Injectable } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { localDayOf, localDaysBetween, localTimeOf, TranslocoService } from '@console/shared/i18n';
import type { JobKind } from '@shared/contracts';
import { catchError, map, of, switchMap } from 'rxjs';

/** Moments of a stop in the active language; read inside a template or a `computed` they follow a language switch. */
@Injectable({ providedIn: 'root' })
export class StopWords {
  private readonly transloco = inject(TranslocoService);
  // After the dictionary has loaded, not when the language changes: each is a lazy chunk (#433).
  private readonly loaded = toSignal(
    this.transloco.langChanges$.pipe(
      switchMap((lang) =>
        this.transloco.load(lang).pipe(
          catchError(() => of(null)),
          map(() => ({ lang })),
        ),
      ),
    ),
    { initialValue: { lang: this.transloco.getActiveLang() } },
  );

  readonly lang = computed(() => this.loaded().lang);

  t(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(`stop.${key}`, params, this.lang());
  }

  /** «Задача разработчика», «Ревью»: the job kinds' one set of names. */
  kind(kind: JobKind): string {
    return this.transloco.translate(`jobs.kind.${kind}`, {}, this.lang());
  }

  /** «сегодня в 14:05», «вчера в 23:10», «24 декабря в 14:05». */
  when(at: string): string {
    const time = localTimeOf(at, this.lang());
    const days = localDaysBetween(Date.now(), at);
    if (days === 0 || days === -1) {
      return this.t(days === 0 ? 'when.today' : 'when.yesterday', { time });
    }
    return this.t('when.day', { day: localDayOf(at, this.lang()), time });
  }

  /** «14:05» today, «24 декабря, 14:05» on another day: for a moment inside a sentence. */
  moment(at: string): string {
    const time = localTimeOf(at, this.lang());
    return localDaysBetween(Date.now(), at) === 0
      ? time
      : this.t('when.other', { day: localDayOf(at, this.lang()), time });
  }
}
