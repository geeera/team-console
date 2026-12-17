import { ChangeDetectionStrategy, Component, computed, ErrorHandler, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import {
  OverviewApi,
  spaceUrlOf,
  UnexpectedOverviewResponse,
  type OverviewProject,
} from '@console/entities/project';
import { demoDayOf } from '@console/entities/sprint';
import { localDayOf, TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Chip, type ChipTone, List, ListRow } from '@console/shared/ui';
import type { OverviewTeamState } from '@shared/contracts';

const TEAM_TONE: Readonly<Record<OverviewTeamState, ChipTone>> = {
  running: 'success',
  paused: 'neutral',
  failing: 'danger',
  unknown: 'warning',
};

type ReadProject = Extract<OverviewProject, { readonly kind: 'read' }>;

type TeamsState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly projects: readonly ReadProject[] }
  | { readonly kind: 'failed' };

/**
 * «Что делают команды» under an empty «Ждут вас» (#1423 C1): one line per project — its sprint and demo day and the
 * team's state — from the All projects read (`GET /api/v1/overview`), each opening the project's board. A project that
 * could not be read is left to the attention rows above, which already say why. The sprint title is untrusted text.
 */
@Component({
  selector: 'tc-caught-up-teams',
  imports: [Chip, List, ListRow, TranslocoPipe],
  template: `
    @switch (state().kind) {
      @case ('ready') {
        @if (projects().length > 0) {
          <h3 class="tc-kicker caught-up__kicker" id="caught-up-teams">
            {{ 'needsYou.caughtUp.teams' | transloco }}
          </h3>
          <tc-list aria-labelledby="caught-up-teams" data-testid="caught-up-teams">
            @for (project of projects(); track project.slug) {
              <tc-list-row [link]="boardUrlOf(project)" [attr.data-project]="project.slug">
                <span tc-row-title>{{ project.name }}</span>
                <span tc-row-subtitle data-testid="caught-up-sprint">
                  @if (project.sprint; as sprint) {
                    <span dir="auto">{{ sprint.title }}</span> ·
                    {{ 'overview.demo' | transloco: { date: demoDateOf(sprint.dueOn) } }}
                  } @else {
                    {{ 'overview.noSprint' | transloco }}
                  }
                </span>
                <tc-chip tc-row-trailing dot [tone]="toneOf(project.team)" data-testid="caught-up-team">{{
                  'overview.team.' + project.team | transloco
                }}</tc-chip>
              </tc-list-row>
            }
          </tc-list>
        }
      }
      @case ('failed') {
        <p class="caught-up__failed" data-testid="caught-up-teams-failed">
          {{ 'needsYou.caughtUp.teamsFailed' | transloco }}
        </p>
      }
    }
  `,
  styles: `
    .caught-up__kicker {
      margin: 0 0 var(--space-2);
    }

    .caught-up__failed {
      margin: 0;
      color: var(--text-2);
      font-size: var(--fs-sm);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CaughtUpTeams {
  private readonly api = inject(OverviewApi);
  private readonly errors = inject(ErrorHandler);
  private readonly transloco = inject(TranslocoService);
  private readonly lang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });

  protected readonly state = signal<TeamsState>({ kind: 'loading' });
  protected readonly projects = computed<readonly ReadProject[]>(() => {
    const state = this.state();
    return state.kind === 'ready' ? state.projects : [];
  });

  constructor() {
    void this.load();
  }

  protected boardUrlOf(project: ReadProject): string {
    return spaceUrlOf(project.slug, 'board');
  }

  protected demoDateOf(dueOn: string): string {
    return localDayOf(demoDayOf(dueOn), this.lang());
  }

  protected toneOf(team: OverviewTeamState): ChipTone {
    return TEAM_TONE[team];
  }

  private async load(): Promise<void> {
    try {
      const { projects } = await this.api.load();
      this.state.set({
        kind: 'ready',
        projects: projects.filter((project): project is ReadProject => project.kind === 'read'),
      });
    } catch (error: unknown) {
      // A refused or unreachable read says so in one quiet line; anything else is a bug the handler should see.
      if (!(error instanceof HttpErrorResponse) && !(error instanceof UnexpectedOverviewResponse)) {
        this.errors.handleError(error);
      }
      this.state.set({ kind: 'failed' });
    }
  }
}
