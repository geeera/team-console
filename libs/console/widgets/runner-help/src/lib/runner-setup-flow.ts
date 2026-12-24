import { inject, Injectable } from '@angular/core';
import { ProjectsStore } from '@console/entities/project';
import { RunnersStore, type RunnerProjectOption } from '@console/entities/runner';
import { AddRunner } from '@console/features/add-runner';
import { EnrolRunner } from '@console/features/enrol-runner';
import { ManageRunner } from '@console/features/manage-runner';
import { isRunnerScopeFixed, type RunnerDto, type RunnerLastCheckDto } from '@shared/contracts';

/** Why the help opened a reused dialog: a line above it, already translated. */
export interface SetupLead {
  readonly lead?: string;
}

/**
 * The runner dialogs composed (#634 PR 4, #1552): «Подключить раннер» with its two hand-overs — the one-time-code
 * dialog for Linux, the new runner's projects — and a runner's projects and check. Settings › Runners and the runner
 * help share it, since features never import each other and the wizard only says what should happen next.
 */
@Injectable({ providedIn: 'root' })
export class RunnerSetupFlow {
  private readonly store = inject(RunnersStore);
  private readonly projectsStore = inject(ProjectsStore);
  private readonly addRunner = inject(AddRunner);
  private readonly enrol = inject(EnrolRunner);
  private readonly manage = inject(ManageRunner);

  /** The account's active projects, as the scope pickers offer them. */
  projects(): readonly RunnerProjectOption[] {
    return this.projectsStore
      .active()
      .map((project) => ({ slug: project.slug, displayName: project.displayName }));
  }

  /** The wizard, then what it asked for; the list is read again whenever a runner may have joined. */
  async connect(options: SetupLead = {}): Promise<void> {
    const account = this.store.account();
    if (account === null) {
      return;
    }
    const outcome = await this.addRunner.open({
      accountId: account.id,
      projects: this.projects(),
      releaseVersion: this.store.release().version,
      ...(options.lead === undefined ? {} : { lead: options.lead }),
    });
    switch (outcome.kind) {
      case 'closed':
        if (outcome.enrolled) {
          await this.store.load();
        }
        return;
      case 'code': {
        const { name, projectScope, allowedProjects } = outcome;
        const issued = await this.enrol.open({
          accountId: account.id,
          projects: this.projects(),
          prefill: { name, projectScope, allowedProjects },
        });
        if (issued) {
          // The runner appears once it has run `enrol` on its host; a fresh read shows it then.
          void this.store.load();
        }
        return;
      }
      case 'pick-projects': {
        await this.store.load();
        const runner = this.store.runners().find((row) => row.id === outcome.runnerId);
        if (runner !== undefined && !isRunnerScopeFixed(runner)) {
          await this.editProjects(runner);
        }
        return;
      }
    }
  }

  /** The runner's projects picker; the list takes the runner as the Worker answered it. */
  async editProjects(runner: RunnerDto, options: SetupLead = {}): Promise<void> {
    const account = this.store.account();
    if (account === null) {
      return;
    }
    const updated = await this.manage.editProjects({
      accountId: account.id,
      runner,
      projects: this.projects(),
      ...(options.lead === undefined ? {} : { lead: options.lead }),
    });
    if (updated !== null) {
      this.store.apply(updated);
    }
  }

  /** The runner check: on its stored result when given one (nothing starts), else a check starts as it opens. */
  async check(
    runner: RunnerDto,
    options: SetupLead & { readonly stored?: RunnerLastCheckDto } = {},
  ): Promise<void> {
    const account = this.store.account();
    if (account === null) {
      return;
    }
    await this.manage.check({
      accountId: account.id,
      runner,
      ...(options.stored === undefined ? {} : { stored: options.stored }),
      ...(options.lead === undefined ? {} : { lead: options.lead }),
    });
  }
}
