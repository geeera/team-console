import { computed, inject, Injectable } from '@angular/core';
import { ProjectsStore } from '@console/entities/project';
import {
  needsRunnerOf,
  RunnersStore,
  runnerHelpOf,
  type RunnerHelp,
  type RunnerHelpProblem,
} from '@console/entities/runner';

/**
 * What the runner help knows (#1552 UX §2): the problem holding the account's work back, from the same runner read
 * Settings › Runners shows. `null` whenever it cannot say: a member (`forbidden`), a failed or pending read — a
 * failed read is never «no runner» — or an account with no project a runner must serve.
 */
@Injectable({ providedIn: 'root' })
export class RunnerHelpState {
  readonly runners = inject(RunnersStore);
  private readonly projects = inject(ProjectsStore);

  readonly help = computed((): RunnerHelp | null => {
    if (this.runners.status() !== 'ready') {
      return null;
    }
    const active = this.projects.status() === 'ready' ? this.projects.active().length : null;
    if (needsRunnerOf(this.runners.pullProjects(), active) !== true) {
      return null;
    }
    return runnerHelpOf(this.runners.runners());
  });

  readonly problem = computed((): RunnerHelpProblem | null => {
    const help = this.help();
    return help === null || help.kind === 'healthy' ? null : help.kind;
  });
}
