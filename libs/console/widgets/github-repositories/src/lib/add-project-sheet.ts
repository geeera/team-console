import { ChangeDetectionStrategy, Component, inject, Injectable } from '@angular/core';
import { NavigationStart, Router } from '@angular/router';
import { TranslocoService } from '@console/shared/i18n';
import { type DialogRef, OpenSheets, Sheet } from '@console/shared/ui';
import { filter } from 'rxjs';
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

/** The screen the sheet is opened over; any navigation away from it ends the add flow. */
const OVERVIEW_PATH = '/overview';

function pathOf(url: string): string {
  return url.split(/[?#]/, 1)[0] ?? url;
}

/**
 * Opens the Add project sheet; a second request while it is open keeps the one on screen. When the flow navigates
 * away (Add by name, «Открыть настройку», a row's «Проект ›»), the sheet and every sheet stacked over it close before
 * the next screen renders: the CDK closes a dialog on Back/Forward only, and the setup checklist must not land under one.
 */
@Injectable({ providedIn: 'root' })
export class AddProjectLauncher {
  private readonly sheet = inject(Sheet);
  private readonly openSheets = inject(OpenSheets);
  private readonly router = inject(Router);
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
    const leaving = this.router.events
      .pipe(
        filter(
          (event): event is NavigationStart =>
            event instanceof NavigationStart && pathOf(event.url) !== OVERVIEW_PATH,
        ),
      )
      .subscribe(() => this.openSheets.closeAll());
    ref.closed.subscribe(() => {
      leaving.unsubscribe();
      if (this.open === ref) {
        this.open = null;
      }
    });
  }
}
