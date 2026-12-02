import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { ProjectsStore } from '@console/entities/project';
import { isPhoneSignal, PinnedColumn } from '@console/shared/ui';
import { RunView } from '@console/widgets/run-view';
import { map } from 'rxjs';
import { BoardSectionPage } from './board-section.page';

/**
 * `/p/:slug/run` (#1036, UX spec D1): the team run. On a Mac the board stays on the left and the run is a pane beside
 * it, like a task (`t/:n`); on the iPhone it is its own page, whose heading takes focus on arrival. Lazy: reached only
 * through the route's `loadComponent`, so the run view never weighs on the board.
 */
@Component({
  selector: 'tc-run-section-page',
  imports: [BoardSectionPage, PinnedColumn, RunView],
  template: `
    @if (!isPhone()) {
      <div class="task-section__board"><tc-board-section-page /></div>
    }
    @if (project(); as project) {
      <tc-run-view
        class="task-section__task run-section__run"
        tcPinnedColumn
        [slug]="project.slug"
        [projectName]="project.displayName"
        [repo]="project.repo"
        (keydown.escape)="onEscape($event)"
      />
    }
  `,
  styleUrl: './task-section.page.css',
  styles: `
    .run-section__run {
      overflow-y: auto;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'task-section m-route-skip',
    '[class.task-section--phone]': 'isPhone()',
    '[class.m-push]': 'isPhone()',
  },
})
export class RunSectionPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly projects = inject(ProjectsStore);
  private readonly view = viewChild(RunView);

  private readonly slug = toSignal(
    (this.route.parent ?? this.route).paramMap.pipe(map((params) => params.get('slug'))),
    { initialValue: null },
  );
  protected readonly project = computed(() => {
    const slug = this.slug();
    return slug === null ? undefined : this.projects.bySlug(slug);
  });
  protected readonly isPhone = isPhoneSignal();

  /** Escape closes the pane on a Mac (not modal, like a task); the phone page has Back. */
  protected onEscape(event: Event): void {
    const slug = this.slug();
    if (this.isPhone() || event.defaultPrevented || slug === null) {
      return;
    }
    event.preventDefault();
    void this.router.navigate(['/p', slug, 'board']);
  }

  constructor() {
    afterNextRender(() => {
      if (this.isPhone()) {
        this.view()?.focusHeading();
      }
    });
  }
}
