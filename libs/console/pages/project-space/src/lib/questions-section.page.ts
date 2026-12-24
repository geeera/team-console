import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ProjectsStore } from '@console/entities/project';
import {
  injectQuestionArrival,
  isRecommendedArrivalRoute,
  questionNumberOf,
  rewriteRecommendedArrival,
} from '@console/entities/push';
import type { QuestionItem } from '@console/entities/question';
import { injectCanWriteProject } from '@console/entities/runner';
import { AnswerQueueButton, AnswerQueueOpener } from '@console/widgets/answer-queue';
import { QuestionList } from '@console/widgets/question-list';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, Icon } from '@console/shared/ui';
import type { NeedsYouProjectRef } from '@shared/contracts';
import { map } from 'rxjs';

/**
 * `/p/:slug/questions` (#16): the project's waiting items in the plugin's inbox order, answerable in place. The
 * slug is the parent route's parameter; the `canMatch` guard has already checked it is an active project.
 * `#n` (a tapped notification, #36) asks the list to bring that item into view; `questions/recommended#n` (the push
 * button «Как рекомендовано», #1323) also asks it to open the confirmation of the recommended answer. A member of the
 * project's account reads the cards and answers none (#1323, `injectCanWriteProject`); the answer route refuses a
 * member anyway.
 * «Ответить по очереди» (#1323) heads the list for the owner while two or more items wait; «Решения проекта» (#1445)
 * opens the decision log filtered to this project, for everyone who reads the list.
 */
@Component({
  selector: 'tc-questions-section-page',
  imports: [AnswerQueueButton, Button, Icon, QuestionList, RouterLink, TranslocoPipe],
  template: `
    @if (project(); as project) {
      <div class="questions-section__head">
        <a
          tc-button
          size="sm"
          variant="quiet"
          class="questions-section__decisions"
          data-testid="questions-decision-log"
          [routerLink]="['/decisions']"
          [queryParams]="{ project: project.slug }"
        >
          <tc-icon name="decisions" size="sm" />{{ 'questions.projectDecisions' | transloco }}
        </a>
        @if (list(); as questions) {
          <tc-answer-queue-button class="questions-section__queue" [source]="questions" />
        }
      </div>
      <tc-question-list
        [project]="project"
        [arrival]="arrival()"
        [readOnly]="!canWrite()"
        (queueRequested)="openQueueAfter($event)"
      />
    }
  `,
  styles: `
    /* #1549 (UX audit P3-15): the head and the list one stack gap apart, as on every page; at 320 px the queue
       button had sat on the first card. */
    :host {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-4);
    }

    .questions-section__head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-2) var(--space-3);
    }

    .questions-section__queue {
      margin-inline-start: auto;
    }

    /* A quiet button's glyph starts at the column's edge, the edge the cards and an empty state's glyph start at. */
    .questions-section__decisions {
      margin-inline-start: calc(var(--space-3) * -1);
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

  constructor() {
    // `questions/recommended` without a number (a saved last path, a typed URL) asks for nothing: the plain list.
    const snapshot = this.route.snapshot;
    const slug = (this.route.parent ?? this.route).snapshot.paramMap.get('slug');
    if (
      slug !== null &&
      isRecommendedArrivalRoute(snapshot) &&
      questionNumberOf(snapshot.fragment) === null
    ) {
      const router = inject(Router);
      // After this navigation ends: a navigation started inside it would cancel it.
      afterNextRender(() => void rewriteRecommendedArrival(router, slug, null));
    }
  }
}
