import { effect, inject, untracked } from '@angular/core';
import { GitHubConnectionStore } from '@console/entities/github-connection';
import { InstallationRepositoriesStore } from '@console/entities/installation-repository';

/**
 * The installation's repositories are read once GitHub is connected, and never before (#194): no list request while
 * not connected. Call in an injection context; the list and the Overview line share the one store.
 */
export function loadRepositoriesWhenConnected(): void {
  const connection = inject(GitHubConnectionStore);
  const store = inject(InstallationRepositoriesStore);
  void connection.ready();
  effect(() => {
    if (connection.view() === 'connected' && store.status() === 'idle') {
      untracked(() => void store.load());
    }
  });
}
