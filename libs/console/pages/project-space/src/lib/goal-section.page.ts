import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { isOnConsoleTracker, ProjectsStore } from '@console/entities/project';
import { isPhoneSignal } from '@console/shared/ui';
import { GoalView, type GoalScreenProject } from '@console/widgets/goal';
import { map } from 'rxjs';

/**
 * `/p/:slug/goal` (#1324): «До цели», how far the project is from its current goal and what is in the way. Read-only,
 * the same for the owner and the account's members. On the phone its heading takes focus on arrival, like the run
 * page; on a Mac focus stays on the tab that was pressed.
 */
@Component({
  selector: 'tc-goal-section-page',
  imports: [GoalView],
  template: `
    @if (project(); as project) {
      <tc-goal-view [project]="project" />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GoalSectionPage {
  private readonly route = inject(ActivatedRoute);
  private readonly projects = inject(ProjectsStore);
  private readonly view = viewChild(GoalView);
  private readonly isPhone = isPhoneSignal();

  private readonly slug = toSignal(
    (this.route.parent ?? this.route).paramMap.pipe(map((params) => params.get('slug'))),
    { initialValue: null },
  );

  protected readonly project = computed<GoalScreenProject | null>(
    () => {
      const slug = this.slug();
      const found = slug === null ? undefined : this.projects.bySlug(slug);
      if (found === undefined) {
        return null;
      }
      const keyPrefix = isOnConsoleTracker(found) ? (found.keyPrefix ?? null) : null;
      return { slug: found.slug, repo: found.repo, keyPrefix };
    },
    {
      equal: (a, b) => a?.slug === b?.slug && a?.repo === b?.repo && a?.keyPrefix === b?.keyPrefix,
    },
  );

  constructor() {
    afterNextRender(() => {
      if (this.isPhone()) {
        this.view()?.focusHeading();
      }
    });
  }
}
