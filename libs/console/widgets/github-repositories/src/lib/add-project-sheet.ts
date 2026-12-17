import { ChangeDetectionStrategy, Component, inject, Injectable } from '@angular/core';
import { TranslocoService } from '@console/shared/i18n';
import { type DialogRef, Sheet } from '@console/shared/ui';
import { GitHubRepositoriesBlock } from './github-repositories-block';

/**
 * «Добавить проект» (#1423 O2): the installation's repositories to add from, moved off All projects into a wide sheet.
 * Each row's Add opens its own check sheet over this one; a project added here shows on All projects behind it at once.
 */
@Component({
  selector: 'tc-add-project-sheet',
  imports: [GitHubRepositoriesBlock],
  template: `<tc-github-repositories-block data-testid="add-project-sheet" />`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AddProjectSheet {}

/** Opens the Add project sheet; a second request while it is open keeps the one on screen. */
@Injectable({ providedIn: 'root' })
export class AddProjectLauncher {
  private readonly sheet = inject(Sheet);
  private readonly transloco = inject(TranslocoService);
  private open: DialogRef<unknown> | null = null;

  get isOpen(): boolean {
    return this.open !== null;
  }

  show(): void {
    if (this.open !== null) {
      return;
    }
    const ref = this.sheet.open(AddProjectSheet, {
      title: this.transloco.translate('shell.addProject'),
      width: 'wide',
    });
    this.open = ref;
    ref.closed.subscribe(() => {
      if (this.open === ref) {
        this.open = null;
      }
    });
  }
}
