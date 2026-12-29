import { ChangeDetectionStrategy, Component, inject, Injector, input, output } from '@angular/core';
import { AttachmentFiles, type AttachmentOpened } from '@console/entities/attachment';
import { AttachmentViewer } from '@console/features/attachment-viewer';
import type { AttachmentDto } from '@shared/contracts';

/**
 * The files of one chat message (#1555), under its text and never wider than the message: the shared grid and rows, and
 * the viewer over them. They keep to the owner's edge as the text does: one or two files take a narrow block, and the
 * pictures stand at its end.
 */
@Component({
  selector: 'tc-chat-files',
  imports: [AttachmentFiles],
  template: `
    <tc-attachment-files
      edge="end"
      [slug]="slug()"
      [files]="files()"
      [canRemove]="canRemove()"
      (opened)="open($event)"
      (removed)="removed.emit($event)"
    />
  `,
  styleUrl: './chat-files.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.tc-chat-files--few]': 'files().length <= 2' },
})
export class ChatFiles {
  private readonly viewer = inject(AttachmentViewer);
  private readonly injector = inject(Injector);

  readonly slug = input.required<string>();
  readonly files = input.required<readonly AttachmentDto[]>();
  /** The account's owner, on a stored message. */
  readonly canRemove = input(false);
  /** The id of a file its owner has just deleted. */
  readonly removed = output<string>();

  protected open({ id, returnFocus }: AttachmentOpened): void {
    void this.viewer.open(
      {
        slug: this.slug(),
        files: this.files(),
        start: id,
        canRemove: this.canRemove(),
        onRemoved: (removed) => this.removed.emit(removed),
        returnFocus,
      },
      this.injector,
    );
  }
}
