import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DOCUMENT,
  inject,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { ProjectsStore } from '@console/entities/project';
import { PersistedStateStore } from '@console/shared/persisted-state';
import { isPhoneSignal, PinnedColumn } from '@console/shared/ui';
import { PastRunView, RunView } from '@console/widgets/run-view';
import { TeamGraph } from '@console/widgets/team-graph';
import { map } from 'rxjs';
import { BoardSectionPage } from './board-section.page';
import { closePane, closesPaneOn } from './pane-focus';

/**
 * `/p/:slug/run` (#1036, UX spec D1): «Команда», the team run. With «Шаги» on a Mac the board stays on the left and the
 * run is a pane beside it, like a task (`t/:n`); with «Схема» (#1155, the default) the team graph takes the whole
 * content area and the board steps aside. On the iPhone it is its own page, whose heading takes focus on arrival.
 * Lazy: reached only through the route's `loadComponent`, and the graph is a deferred chunk of its own. With `?run=`
 * (#1242) an older run's story takes the pane, read-only, beside the board in either view.
 */
@Component({
  selector: 'tc-run-section-page',
  imports: [BoardSectionPage, PastRunView, PinnedColumn, RunView, TeamGraph],
  template: `
    @if (!isPhone() && (!isGraph() || pastRunId() !== null)) {
      <div class="task-section__board"><tc-board-section-page /></div>
    }
    @if (project(); as project) {
      @if (pastRunId(); as runId) {
        <tc-past-run-view
          class="task-section__task run-section__run"
          tcPinnedColumn
          [slug]="project.slug"
          [runId]="runId"
          [repo]="project.repo"
          (keydown.escape)="onEscape($event)"
        />
      } @else {
        <tc-run-view
          #runView
          class="task-section__task run-section__run"
          [class.run-section__run--graph]="isGraph()"
          tcPinnedColumn
          [slug]="project.slug"
          [projectName]="project.displayName"
          [repo]="project.repo"
          (keydown.escape)="onEscape($event)"
        >
          @if (isGraph() && runView.status() !== 'error') {
            @defer (on immediate) {
              <tc-team-graph
                [slug]="project.slug"
                [run]="runView.graphRun()"
                [startedAt]="runView.runningSince()"
                [canManage]="runView.canManage()"
                [isRunStale]="runView.staleKey() !== null"
              />
            }
          }
        </tc-run-view>
      }
    }
  `,
  styleUrl: './task-section.page.css',
  styles: `
    .run-section__run {
      overflow-y: auto;
    }

    .run-section__run--graph {
      position: static;
      flex: 1;
      min-width: 0;
      max-height: none;
    }

    /* #1518 (UX audit P2-12): the phone page runs edge to edge, but its words keep the space's inset like every other
       section's, the top one included (the page's margin takes the space's away); only the team graph's canvas steps
       back out to the edges (team-graph.css). */
    :host(.task-section--phone) .run-section__run {
      padding-block-start: var(--space-body-pad-top, var(--space-0));
      padding-inline: var(--space-body-pad-x, var(--space-0));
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
  private readonly document = inject(DOCUMENT);
  private readonly view = viewChild(RunView);
  private readonly pastView = viewChild(PastRunView);

  private readonly slug = toSignal(
    (this.route.parent ?? this.route).paramMap.pipe(map((params) => params.get('slug'))),
    { initialValue: null },
  );
  /** `?run=`: an older run to read (#1242); the API answers 404 for an id that is not one of the project's runs. */
  protected readonly pastRunId = toSignal(
    this.route.queryParamMap.pipe(map((params) => params.get('run') || null)),
    { initialValue: null },
  );
  protected readonly project = computed(() => {
    const slug = this.slug();
    return slug === null ? undefined : this.projects.bySlug(slug);
  });
  protected readonly isPhone = isPhoneSignal();
  private readonly persisted = inject(PersistedStateStore);
  protected readonly isGraph = computed(() => this.persisted.teamView() === 'graph');

  /**
   * Escape closes the pane on a Mac (not modal, like a task) and focus goes back to the link that opened it; an
   * Escape from a field is the field's own (#1517). The phone page has Back.
   */
  protected onEscape(event: Event): void {
    const slug = this.slug();
    if (this.isPhone() || slug === null || !closesPaneOn(event)) {
      return;
    }
    event.preventDefault();
    void closePane(this.router, this.document, ['/p', slug, 'board']);
  }

  constructor() {
    afterNextRender(() => {
      if (this.isPhone()) {
        (this.pastView() ?? this.view())?.focusHeading();
      }
    });
  }
}
