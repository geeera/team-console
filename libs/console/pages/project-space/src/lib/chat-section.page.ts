import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { ProjectsStore } from '@console/entities/project';
import { projectAccountRoleOf, RunnersApi } from '@console/entities/runner';
import { ChatThread } from '@console/widgets/chat-thread';
import { map } from 'rxjs';

/**
 * `/p/:slug/chat` (#17): the project's PM chat. The slug is the parent route's parameter; the `canMatch` guard has
 * already checked it is an active project. A member of the project's account reads the thread and never writes it
 * (owner decision 2026-11-30): the caller's role in that account (`projectAccountRoleOf`, #870) hides the composer up
 * front, and the Worker's 403 hides it for anyone the role read could not place.
 */
@Component({
  selector: 'tc-chat-section-page',
  imports: [ChatThread],
  template: `
    @if (project(); as project) {
      <tc-chat-thread [slug]="project.slug" [name]="project.name" [canWrite]="canWrite()" />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChatSectionPage {
  private readonly projects = inject(ProjectsStore);
  private readonly runners = inject(RunnersApi);
  private readonly route = inject(ActivatedRoute);

  private readonly slug = toSignal(
    (this.route.parent ?? this.route).paramMap.pipe(map((params) => params.get('slug'))),
    { initialValue: null },
  );

  // Equal by value: a registry refresh must not reload the thread it feeds.
  protected readonly project = computed(
    () => {
      const slug = this.slug();
      const found = slug === null ? undefined : this.projects.bySlug(slug);
      return found === undefined
        ? null
        : { slug: found.slug, name: found.displayName, accountId: found.accountId ?? null };
    },
    { equal: (a, b) => a?.slug === b?.slug && a?.name === b?.name && a?.accountId === b?.accountId },
  );

  /** `false` once the accounts read placed the caller as a member; until then the composer shows. */
  private readonly isMember = signal(false);
  protected readonly canWrite = computed(() => !this.isMember());

  constructor() {
    effect(() => {
      const project = this.project();
      untracked(() => {
        this.isMember.set(false);
        if (project !== null) {
          void this.readRole(project.slug, project.accountId ?? undefined);
        }
      });
    });
  }

  private async readRole(slug: string, accountId: string | undefined): Promise<void> {
    const accounts = await this.runners.accounts();
    if (this.project()?.slug !== slug || !accounts.ok) {
      return;
    }
    this.isMember.set(projectAccountRoleOf(accounts.value, accountId) === 'member');
  }
}
