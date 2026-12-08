import { ChangeDetectionStrategy, Component, inject, type Signal } from '@angular/core';
import { DIALOG_DATA, DialogRef } from '@console/shared/ui';
import { TeamGraphDetails, type TeamGraphSelection } from './team-graph-details';
import type { TeamGraphView } from '@console/entities/team-graph';
import type { TeamQuickEditStore } from '@console/features/team-quick-edit';
import type { ResolvedTeamConfigDto, TeamGraphDto } from '@shared/contracts';

/** What the iPhone's details sheet shows; a signal, so the sheet follows the graph's next reads while it is open. */
export interface TeamGraphDetailsState {
  readonly selection: TeamGraphSelection;
  readonly view: TeamGraphView;
  readonly graph: TeamGraphDto;
  readonly config: ResolvedTeamConfigDto | null;
  readonly slug: string;
  readonly canManage: boolean;
  /** The graph's own store: the sheet opens outside the graph's injector, so it is handed over. */
  readonly quickEdit: TeamQuickEditStore | null;
}

export interface TeamGraphDetailsSheetData {
  readonly state: Signal<TeamGraphDetailsState | null>;
}

/** The details as a `Sheet` body on the iPhone: the sheet draws the title and Close, and returns focus to the node. */
@Component({
  selector: 'tc-team-graph-details-sheet',
  imports: [TeamGraphDetails],
  template: `
    @if (data.state(); as state) {
      <tc-team-graph-details
        [selection]="state.selection"
        [view]="state.view"
        [graph]="state.graph"
        [config]="state.config"
        [slug]="state.slug"
        [canManage]="state.canManage"
        [quickEdit]="state.quickEdit"
        (closed)="dialog.close()"
      />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TeamGraphDetailsSheet {
  protected readonly data = inject<TeamGraphDetailsSheetData>(DIALOG_DATA);
  protected readonly dialog = inject(DialogRef);
}
