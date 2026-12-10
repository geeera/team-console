import { ChangeDetectionStrategy, Component, computed, inject, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { ProjectsStore } from '@console/entities/project';
import { injectQuestionArrival } from '@console/entities/push';
import type { QuestionItem } from '@console/entities/question';
import { injectCanWriteProject } from '@console/entities/runner';
import { AnswerQueueButton, AnswerQueueOpener } from '@console/widgets/answer-queue';
import { QuestionList } from '@console/widgets/question-list';
import type { NeedsYouProjectRef } from '@shared/contracts';
import { map } from 'rxjs';

/**
 * `/p/:slug/questions` (#16): the project's waiting items in the plugin's inbox order, answerable in place. The
 * slug is the parent route's parameter; the `canMatch` guard has already checked it is an active project.
 * `#n` (a tapped notification, #36) asks the list to bring that item into view. A member of the project's account
 * reads the cards and answers none (#1323, `injectCanWriteProject`); the answer route refuses a member anyway.
 * «Ответить по очереди» (#1323) heads the list for the owner while two or more items wait.
 */
@Component({
  selector: 'tc-questions-section-page',
  imports: [AnswerQueueButton, QuestionList],
  template: `
    @if (project(); as project) {
      @if (list(); as questions) {
        <div class="questions-section__head">
          <tc-answer-queue-button [source]="questions" />
        </div>
      }
      <tc-question-list
        [project]="project"
        [arrival]="arrival()"
        [readOnly]="!canWrite()"
        (queueRequested)="openQueueAfter($event)"
      />
    }
  `,
  styles: `
    .questions-section__head {
      display: flex;
      justify-content: flex-end;
    }

    .questions-section__head:has(> tc-answer-queue-button:empty) {
      display: none;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QuestionsSectionPage {
  private readonly projects = inject(ProjectsStore);
  private readonly route = inject(ActivatedRoute);

  private readonly queue = inject(AnswerQueueOpener);
  protected readonly list = viewChild(QuestionList);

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
  /** A receipt's «ответить по очереди»: the rest of the list, after the item just answered (#1323). */
  protected openQueueAfter(answered: QuestionItem): void {
    const list = this.list();
    if (list !== undefined) {
      void this.queue.openAfter(list, answered);
    }
  }

  protected readonly canWrite = injectCanWriteProject(() => {
    const slug = this.slug();
    return slug === null ? null : (this.projects.bySlug(slug) ?? null);
  });
}
