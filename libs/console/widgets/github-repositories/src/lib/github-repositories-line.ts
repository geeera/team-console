import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { GitHubConnectionStore } from '@console/entities/github-connection';
import { InstallationRepositoriesStore, repositoryGroupsOf } from '@console/entities/installation-repository';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, Icon } from '@console/shared/ui';
import { AddProjectLauncher } from './add-project-sheet';
import { loadRepositoriesWhenConnected } from './repositories-autoload';

/**
 * All projects' one line about GitHub (#1423 O2): «Доступны на GitHub: N ›» once the list is read, «Добавить проект с
 * GitHub ›» while it is not (not connected, loading, or refused). Either opens the Add project sheet.
 */
@Component({
  selector: 'tc-github-repositories-line',
  imports: [Button, Icon, TranslocoPipe],
  template: `
    <button
      tc-button
      variant="quiet"
      type="button"
      data-testid="overview-github-line"
      aria-haspopup="dialog"
      (click)="launcher.show()"
    >
      <tc-icon name="github" size="sm" />
      @if (addable(); as count) {
        <span data-testid="overview-github-count">{{
          'overview.github.line' | transloco: { n: count.n }
        }}</span>
      } @else {
        <span>{{ 'overview.github.add' | transloco }}</span>
      }
      <tc-icon name="chevron-right" size="sm" />
    </button>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GitHubRepositoriesLine {
  private readonly store = inject(InstallationRepositoriesStore);
  private readonly connection = inject(GitHubConnectionStore);
  protected readonly launcher = inject(AddProjectLauncher);

  /** Wrapped so a count of 0 still reads as known. */
  protected readonly addable = computed<{ readonly n: number } | null>(() =>
    this.connection.view() === 'connected' && this.store.status() === 'ready'
      ? { n: repositoryGroupsOf(this.store.repositories()).addable.length }
      : null,
  );

  constructor() {
    loadRepositoriesWhenConnected();
  }
}
