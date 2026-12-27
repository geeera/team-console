import type { TranslocoService } from '@console/shared/i18n';
import { ConfirmFailure } from '@console/shared/ui';

/** Names after a colon, so without a last "and"; `Intl.ListFormat` adds one or drops the commas in some languages. */
export function listOf(names: readonly string[]): string {
  return names.join(', ');
}

/** A refusal nobody can retry: only «Закрыть» is left. */
export function closedFailure(message: string, transloco: TranslocoService): ConfirmFailure {
  return new ConfirmFailure(message, undefined, undefined, {
    confirm: 'none',
    cancelLabel: transloco.translate('stop.close'),
  });
}
