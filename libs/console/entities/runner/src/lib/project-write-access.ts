import { computed, effect, inject, untracked, type Signal } from '@angular/core';
import { projectAccountRoleOf } from './runner.model';
import { RunnersStore } from './runners.store';

/**
 * Whether a project's surface offers its writes (#17, #1173). Only a caller the memberships place as a `member` of
 * the project's account is read-only; until then, and after a failed read, the writes show and the Worker's 403 is
 * the backstop. `project` is `null` until the page knows which project it shows, and nothing is read before that.
 * Call in an injection context.
 */
export function injectCanWriteProject(
  project: () => { readonly accountId?: string | undefined } | null,
): Signal<boolean> {
  const runners = inject(RunnersStore);

  effect(() => {
    if (project() !== null) {
      untracked(() => void runners.ready());
    }
  });

  return computed(() => projectAccountRoleOf(runners.memberships(), project()?.accountId) !== 'member');
}
