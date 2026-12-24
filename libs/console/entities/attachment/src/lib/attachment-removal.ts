import { inject, Injectable } from '@angular/core';
import { TranslocoService } from '@console/shared/i18n';
import { ConfirmFailure, Sheet } from '@console/shared/ui';
import type { AttachmentDto } from '@shared/contracts';
import { AttachmentsApi } from './attachments.api';

/**
 * The owner's «Удалить файл?» (#1555), one for the row's menu and the viewer. `true` once the file is gone; a refused
 * delete stays in the dialog with a way to try again. The focus goes back to `opener` by name: the dialog returns it to
 * what had it before, and Safari never focuses a pressed button.
 */
@Injectable({ providedIn: 'root' })
export class AttachmentRemoval {
  private readonly api = inject(AttachmentsApi);
  private readonly sheet = inject(Sheet);
  private readonly transloco = inject(TranslocoService);

  async confirm(slug: string, file: AttachmentDto, opener: HTMLElement | null): Promise<boolean> {
    const t = (key: string): string => this.transloco.translate(`attachments.remove.${key}`);
    const isRemoved = await this.sheet.confirm({
      title: t('title'),
      message: t('message'),
      confirmLabel: t('ok'),
      cancelLabel: t('cancel'),
      busyLabel: t('busy'),
      tone: 'danger',
      action: async () => {
        const removed = await this.api.remove(slug, file.id);
        // Gone already (another tab, the storage period): that is what was asked for.
        if (!removed.ok && removed.failure.kind !== 'not-found') {
          throw new ConfirmFailure(t('failed'));
        }
      },
    });
    if (opener?.isConnected === true) {
      opener.focus();
    }
    return isRemoved;
  }
}

/** The file as every list shows it once its owner deleted it, before the next read says the same. */
export function deletedByOwner<T extends AttachmentDto>(file: T, now: Date): T {
  return { ...file, state: 'deleted', deletedReason: 'owner', deletedAt: now.toISOString() };
}
