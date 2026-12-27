import { ChangeDetectionStrategy, Component, computed, inject, input, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { ProjectsStore } from '@console/entities/project';
import { GateSourceSwitch } from '@console/features/gate-source';
import { ScheduleEditor } from '@console/features/schedule';
import { ProjectStops } from '@console/features/stop-account';
import { TeamConfigEditor } from '@console/features/team-config';
import { TranslocoPipe } from '@console/shared/i18n';
import { Icon } from '@console/shared/ui';

/**
 * `/settings/projects/:slug/team` (#688): Settings › project › Team, in the sub-page frame of Settings › Runners and
 * its own lazy chunk. The page is the frame and the way back; the editor owns the form, its states and its save. The
 * schedule (#1037) and the gate-source switch (#1106, drawn only for the owner) sit below it, side by side on a Mac.
 */
@Component({
  selector: 'tc-team-page',
  imports: [GateSourceSwitch, Icon, RouterLink, ScheduleEditor, TeamConfigEditor, TranslocoPipe],
  template: `
    <div class="tc-page tc-page--wide subpage team-page">
      <nav class="subpage__crumbs" [attr.aria-label]="'settings.breadcrumb' | transloco">
        <a [routerLink]="['/settings/projects', slug()]" data-testid="team-back">
          <tc-icon name="chevron-left" size="sm" />{{ projectName() }}
        </a>
      </nav>
      <tc-team-config-editor
        [slug]="slug()"
        [projectName]="projectName()"
        [focus]="focus() ?? null"
        [fragment]="fragment()"
      />
      <!-- #1423 S4a: two peers side by side once the frame holds two --grid-min-card columns. -->
      <div class="tc-grid">
        <!-- #1037: the scheduled start; its own draft and explicit save, outside the editor's save bar. -->
        <tc-schedule-editor [slug]="slug()" [isStopped]="stops.of(slug()) !== null" />
        <!-- #1106: an immediate, audited action of its own, outside the editor's draft and save bar. -->
        <tc-gate-source-switch [slug]="slug()" />
      </div>
    </div>
  `,
  styleUrls: ['../settings-subpage.css'],
  styles: `
    .team-page {
      padding-bottom: var(--space-8);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TeamPage {
  private readonly projects = inject(ProjectsStore);
  protected readonly stops = inject(ProjectStops);
  private readonly editor = viewChild(TeamConfigEditor);
  /** `#role-<role>` / `#gates` (the graph's «Настроить»): the editor scrolls to that row. */
  protected readonly fragment = toSignal(inject(ActivatedRoute).fragment, { initialValue: null });

  /** The route's `:slug`, bound by the router (`withComponentInputBinding`). */
  readonly slug = input.required<string>();
  /** `?focus=budget` from the Needs-you "Open budget" link (#688), bound by the router like the slug. */
  readonly focus = input<string | undefined>(undefined);

  protected readonly projectName = computed(
    () => this.projects.bySlug(this.slug())?.displayName ?? this.slug(),
  );

  constructor() {
    void this.projects.ready();
  }

  /** Unsaved edits ask "Leave without saving?" first. */
  canLeave(): Promise<boolean> {
    return this.editor()?.confirmLeave() ?? Promise.resolve(true);
  }
}
