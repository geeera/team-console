import { localSizeOf, type TranslocoService } from '@console/shared/i18n';
import type { AttachmentDeletedReason } from '@shared/contracts';
import type { AttachmentFailure, AttachmentFailureKind } from './attachment-failure';

const FAILURE_KEYS: Readonly<Record<AttachmentFailureKind, string>> = {
  'too-large': 'attachments.err.tooLarge',
  empty: 'attachments.err.empty',
  quota: 'attachments.err.quota',
  rate: 'attachments.err.rate',
  budget: 'attachments.err.budget',
  restart: 'attachments.err.check',
  refused: 'attachments.err.refused',
  invalid: 'attachments.err.name',
  off: 'attachments.err.off',
  forbidden: 'attachments.err.forbidden',
  'not-found': 'attachments.err.check',
  connection: 'attachments.err.connection',
  metadata: 'attachments.err.metadata',
  'metadata-size': 'attachments.err.metadataSize',
  cancelled: 'attachments.err.error',
  'session-expired': 'attachments.err.error',
  error: 'attachments.err.error',
};

/** Why an upload stopped, in the active language and with its numbers. */
export function uploadFailureTextOf(failure: AttachmentFailure, transloco: TranslocoService): string {
  const lang = transloco.getActiveLang();
  const { kind, usedBytes, limitBytes, retryAfterSeconds } = failure;
  const hasNumbers = (kind !== 'quota' || usedBytes !== null) && limitBytes !== null;
  if ((kind === 'quota' || kind === 'too-large') && !hasNumbers) {
    return transloco.translate(FAILURE_KEYS.error);
  }
  return transloco.translate(FAILURE_KEYS[kind], {
    max: limitBytes === null ? '' : localSizeOf(limitBytes, lang),
    used: usedBytes === null ? '' : localSizeOf(usedBytes, lang),
    n: Math.max(1, Math.ceil((retryAfterSeconds ?? 60) / 60)),
  });
}

/** «Файл удалён» or «Файл удалён: истёк срок хранения». */
export function deletedTextKeyOf(reason: AttachmentDeletedReason | null): string {
  return reason === 'expired' ? 'attachments.file.expired' : 'attachments.file.deleted';
}
