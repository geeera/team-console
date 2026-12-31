import { ErrorHandler, inject, Injectable, type Injector } from '@angular/core';
import { LAZY_CHUNK_FAILURE, Sheet } from '@console/shared/ui';
import type { ShownAttachment } from '@console/entities/attachment';
import type { AttachmentViewerData } from './attachment-viewer-dialog';

export interface AttachmentViewerOptions {
  readonly slug: string;
  /** The files of one task or comment; the viewer turns through its pictures and videos, in this order. */
  readonly files: readonly ShownAttachment[];
  /** The id of the file to open on. */
  readonly start: string;
  /** The account's owner: the viewer then offers «Удалить», behind the shared confirm. */
  readonly canRemove: boolean;
  /** The owner deleted this file in the viewer; the list under it changes too. */
  readonly onRemoved: (id: string) => void;
  /** Puts the focus back where the viewer was opened from; the shell alone cannot, as Safari focuses no pressed button. */
  readonly returnFocus: () => void;
}

/**
 * Opens a picture or a video of a task (#1555) over the whole screen, on the kit's dialog shell: Escape and ✕ close,
 * focus goes back to the tile (`returnFocus`). The viewer's code is a chunk of its own, loaded on the first opening.
 */
@Injectable({ providedIn: 'root' })
export class AttachmentViewer {
  private readonly sheet = inject(Sheet);
  private readonly errors = inject(ErrorHandler);
  private isOpening = false;

  /** `injector` is the opener's own: the app's recovery from a failed chunk is provided on the shell, not at the root. */
  async open(options: AttachmentViewerOptions, injector: Injector): Promise<void> {
    if (this.isOpening) {
      return;
    }
    this.isOpening = true;
    let chunk: typeof import('./attachment-viewer-dialog');
    try {
      chunk = await import('./attachment-viewer-dialog');
    } catch (error: unknown) {
      this.errors.handleError(error);
      injector.get(LAZY_CHUNK_FAILURE, null)?.lazyChunkFailed(error);
      return;
    } finally {
      this.isOpening = false;
    }
    const title = chunk.viewerTitleOf(options);
    const ref = this.sheet.open<void, AttachmentViewerData>(chunk.AttachmentViewerDialog, {
      title,
      data: { ...options, title },
      size: 'full',
      autoFocus: '.tc-sheet__close',
    });
    ref.closed.subscribe(() => options.returnFocus());
  }
}
