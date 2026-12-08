import { ChangeDetectionStrategy, Component, computed, effect, inject, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { ProjectsStore } from '@console/entities/project';
import { projectAccountRoleOf, RunnersStore } from '@console/entities/runner';
import { DesignCanvas } from '@console/widgets/design-canvas';
import { map } from 'rxjs';

/**
 * `/p/:slug/artifacts`: the design canvas (#780 S5). The owner removed the list view on 2026-12-03; decisions sit on
 * the board as cards, and the canvas carries the accessible model itself. A member of the project's account sees the
 * board and Правка read-only (#1173): the caller's role there (`projectAccountRoleOf`, as the chat reads it) decides,
 * and the Worker's 403 stays the backstop for anyone the role read could not place.
 */
@Component({
  selector: 'tc-artifacts-section-page',
  imports: [DesignCanvas],
  template: `
    @if (slug(); as slug) {
      <tc-design-canvas [slug]="slug" [canWrite]="canWrite()" />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-artifacts' },
})
export class ArtifactsSectionPage {
  private readonly route = inject(ActivatedRoute);
  private readonly projects = inject(ProjectsStore);
  private readonly runners = inject(RunnersStore);

  protected readonly slug = toSignal(
    (this.route.parent ?? this.route).paramMap.pipe(map((params) => params.get('slug'))),
    { initialValue: null },
  );

  private readonly accountId = computed(() => {
    const slug = this.slug();
    return slug === null ? undefined : (this.projects.bySlug(slug)?.accountId ?? undefined);
  });

  protected readonly canWrite = computed(
    () => projectAccountRoleOf(this.runners.memberships(), this.accountId()) !== 'member',
  );

  constructor() {
    effect(() => {
      if (this.slug() !== null) {
        // The memberships; a failed read leaves the owner's view and the Worker's 403.
        untracked(() => void this.runners.ready());
      }
    });
  }
}
