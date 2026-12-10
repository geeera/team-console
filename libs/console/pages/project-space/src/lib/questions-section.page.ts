import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { ProjectsStore } from '@console/entities/project';
import { injectQuestionArrival } from '@console/entities/push';
import { injectCanWriteProject } from '@console/entities/runner';
import { QuestionList } from '@console/widgets/question-list';
import type { NeedsYouProjectRef } from '@shared/contracts';
import { map } from 'rxjs';

/**
 * `/p/:slug/questions` (#16): the project's waiting items in the plugin's inbox order, answerable in place. The
 * slug is the parent route's parameter; the `canMatch` guard has already checked it is an active project.
 * `#n` (a tapped notification, #36) asks the list to bring that item into view. A member of the project's account
 * reads the cards and answers none (#1323, `injectCanWriteProject`); the answer route refuses a member anyway.
 */
@Component({
  selector: 'tc-questions-section-page',
  imports: [QuestionList],
  template: `
    @if (project(); as project) {
      <tc-question-list [project]="project" [arrival]="arrival()" [readOnly]="!canWrite()" />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QuestionsSectionPage {
  private readonly projects = inject(ProjectsStore);
  private readonly route = inject(ActivatedRoute);

  protected readonly arrival = injectQuestionArrival();

  private readonly slug = toSignal(
    (this.route.parent ?? this.route).paramMap.pipe(map((params) => params.get('slug'))),
    { initialValue: null },
  );

  // Equal by value: a registry refresh must not reload the list it feeds.
  protected readonly project = computed<NeedsYouProjectRef | null>(
    () => {
      const slug = this.slug();
      const found = slug === null ? undefined : this.projects.bySlug(slug);
      return found === undefined ? null : { slug: found.slug, name: found.displayName };
    },
    { equal: (a, b) => a?.slug === b?.slug && a?.name === b?.name },
  );
  protected readonly canWrite = injectCanWriteProject(() => {
    const slug = this.slug();
    return slug === null ? null : (this.projects.bySlug(slug) ?? null);
  });
}
