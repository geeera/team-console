import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { isOnConsoleTracker, ProjectsStore } from '@console/entities/project';
import { injectCanWriteProject, projectPauseOf, RunnersStore } from '@console/entities/runner';
import { localTimeOf, TranslocoService } from '@console/shared/i18n';
import { ChatThread, type ChatPauseLine } from '@console/widgets/chat-thread';
import { map } from 'rxjs';

/**
 * `/p/:slug/chat` (#17): the project's PM chat. The slug is the parent route's parameter; the `canMatch` guard has
 * already checked it is an active project. A member of the project's account reads the thread and never writes it
 * (owner decision 2026-11-30): the caller's role in that account (`injectCanWriteProject`, #870) hides the composer up
 * front, and the Worker's 403 hides it for anyone the role read could not place. The owner's runner pause comes from
 * the same `RunnersStore` the board reads (#571), so the paused line says until when.
 */
@Component({
  selector: 'tc-chat-section-page',
  imports: [ChatThread],
  template: `
    @if (project(); as project) {
      <tc-chat-thread
        [slug]="project.slug"
        [name]="project.name"
        [canWrite]="canWrite()"
        [pause]="pauseLine()"
        [isConsoleTracker]="project.isConsoleTracker"
      />
    }
  `,
  // The body's height, handed on to the thread (#1518): its log sits on the composer at the bottom of the screen.
  styles: `
    :host {
      display: flex;
      flex: 1 0 auto;
      flex-direction: column;
    }

    tc-chat-thread {
      flex: 1 0 auto;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChatSectionPage {
  private readonly projects = inject(ProjectsStore);
  private readonly runners = inject(RunnersStore);
  private readonly route = inject(ActivatedRoute);
  private readonly transloco = inject(TranslocoService);

  private readonly slug = toSignal(
    (this.route.parent ?? this.route).paramMap.pipe(map((params) => params.get('slug'))),
    { initialValue: null },
  );
  private readonly lang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });

  // Equal by value: a registry refresh must not reload the thread it feeds.
  protected readonly project = computed(
    () => {
      const slug = this.slug();
      const found = slug === null ? undefined : this.projects.bySlug(slug);
      return found === undefined
        ? null
        : {
            slug: found.slug,
            name: found.displayName,
            accountId: found.accountId ?? undefined,
            isConsoleTracker: isOnConsoleTracker(found),
          };
    },
    {
      equal: (a, b) =>
        a?.slug === b?.slug &&
        a?.name === b?.name &&
        a?.accountId === b?.accountId &&
        a?.isConsoleTracker === b?.isConsoleTracker,
    },
  );

  // Also reads the runners the paused line below comes from.
  protected readonly canWrite = injectCanWriteProject(this.project);

  /** The project's runners all paused on a limit: until when, in the reader's language. A member reads no runners. */
  protected readonly pauseLine = computed((): ChatPauseLine | null => {
    const project = this.project();
    if (project === null) {
      return null;
    }
    const pause = projectPauseOf(this.runners.runnersOfAccount(project.accountId), project.slug);
    return pause === null ? null : { reason: pause.reason, time: localTimeOf(pause.until, this.lang()) };
  });
}
