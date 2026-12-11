import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  NODE_ROLES,
  type TeamGraphNodeId,
  type TeamGraphNodeView,
  type TeamGraphView,
} from '@console/entities/team-graph';
import { projectQuestionsRouteOf } from '@console/entities/project';
import {
  hasNoSwitch,
  isNeverOff,
  TEAM_ANCHOR_GATES,
  teamRoleAnchorOf,
  teamSettingsUrlOf,
} from '@console/entities/team-config';
import { QuickEditRole, QuickEditStatus, type TeamQuickEditStore } from '@console/features/team-quick-edit';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, Icon, IconButton, LiveDot } from '@console/shared/ui';
import {
  ORCHESTRATE_MAX_STEPS,
  type ResolvedTeamConfigDto,
  type TeamGraphDto,
  type TeamRole,
} from '@shared/contracts';
import { modelNameKeyOf, nodeNameKeyOf, roleNameKeyOf } from '../team-graph-words';

/** What the details show: a stage of the flow, or one of the supporting roles. */
export type TeamGraphSelection =
  | { readonly kind: 'node'; readonly id: TeamGraphNodeId }
  | { readonly kind: 'helper'; readonly role: TeamRole };

export const selectionKeyOf = (selection: TeamGraphSelection): string =>
  selection.kind === 'node' ? selection.id : `helper:${selection.role}`;

interface ConfigureLink {
  readonly key: string;
  readonly fragment: string;
}

/** «Настроить роль / проверки / спринт»: Settings › Team scrolled to the row (#1154's anchors). */
function configureLinkOf(selection: TeamGraphSelection): ConfigureLink | null {
  if (selection.kind === 'helper') {
    return { key: 'teamGraph.details.configure', fragment: teamRoleAnchorOf(selection.role) };
  }
  switch (selection.id) {
    case 'you':
      return null;
    case 'qa':
    case 'review':
    case 'merge':
      return { key: 'teamGraph.details.configureGates', fragment: TEAM_ANCHOR_GATES };
    case 'queue':
      // The sprint caps sit in the Rules group beside the gates.
      return { key: 'teamGraph.details.configureSprint', fragment: TEAM_ANCHOR_GATES };
    default: {
      const role = NODE_ROLES[selection.id][0];
      return role === undefined
        ? null
        : { key: 'teamGraph.details.configure', fragment: teamRoleAnchorOf(role) };
    }
  }
}

/**
 * A stage's details (#781 S3, UX spec §2.1): the text equivalent of a node — what it does now, every setting in
 * words, its gate rule — and «Настроить» for the owner. A side panel beside the graph on a Mac (with its own head),
 * the body of a `Sheet` on the iPhone (whose head is the sheet's).
 */
@Component({
  selector: 'tc-team-graph-details',
  imports: [Button, Icon, IconButton, LiveDot, QuickEditRole, QuickEditStatus, RouterLink, TranslocoPipe],
  templateUrl: './team-graph-details.html',
  styleUrl: './team-graph-details.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TeamGraphDetails {
  readonly selection = input.required<TeamGraphSelection>();
  readonly view = input.required<TeamGraphView>();
  readonly graph = input.required<TeamGraphDto>();
  readonly config = input<ResolvedTeamConfigDto | null>(null);
  readonly slug = input.required<string>();
  readonly canManage = input(false);
  /** Variant Б (#1156): the switch and model of each role, shown when the Worker's team-config read allows it. */
  readonly quickEdit = input<TeamQuickEditStore | null>(null);
  /** The panel draws its own title and Close; inside a sheet the sheet does. */
  readonly hasHead = input(false);
  readonly closed = output<void>();

  protected readonly titleId = 'tc-team-graph-details-title';
  protected readonly maxSteps = ORCHESTRATE_MAX_STEPS;
  protected readonly modelKey = modelNameKeyOf;
  protected readonly roleKey = roleNameKeyOf;

  protected readonly node = computed((): TeamGraphNodeView | null => {
    const selection = this.selection();
    return selection.kind === 'node'
      ? (this.view().nodes.find((node) => node.id === selection.id) ?? null)
      : null;
  });
  protected readonly titleKey = computed(() => {
    const selection = this.selection();
    return selection.kind === 'node' ? nodeNameKeyOf(selection.id) : roleNameKeyOf(selection.role);
  });
  protected readonly roles = computed((): readonly TeamRole[] => {
    const selection = this.selection();
    return selection.kind === 'node' ? NODE_ROLES[selection.id] : [selection.role];
  });
  protected readonly helperRunning = computed(() => {
    const selection = this.selection();
    return selection.kind === 'helper' ? this.graph().roles[selection.role].running : 0;
  });
  /**
   * Why a queued job waits (G6): for a runner while none is ready, for the reset while the limits policy holds every
   * runner at zero (#1326), otherwise just queued.
   */
  protected readonly queuedKey = computed(() => {
    switch (this.graph().runnerAvailability) {
      case 'ready':
        return 'teamGraph.details.queued';
      case 'limited':
        return 'teamGraph.details.waitsLimit';
      default:
        return 'teamGraph.details.waitsRunner';
    }
  });
  protected readonly configure = computed(() =>
    this.canManage() ? configureLinkOf(this.selection()) : null,
  );
  protected readonly settingsUrl = computed(() => teamSettingsUrlOf(this.slug()));
  protected readonly questionsLink = computed(() => projectQuestionsRouteOf(this.slug()));

  protected readonly gatePolicy = computed(() => {
    const config = this.config();
    const node = this.node();
    if (config === null || node === null) {
      return null;
    }
    return node.id === 'qa' ? config.gates.qa : node.id === 'review' ? config.gates.reviewer : null;
  });

  /** The quick controls replace the text of the switch and the model; the Worker's `canManage` decides, not the page. */
  protected readonly quickStore = computed(() => {
    const store = this.quickEdit();
    return store?.canEdit() ? store : null;
  });
  /** The note and the last save's outcome, under the roles; after a 403 it says why the controls went. */
  protected readonly statusStore = computed(() => {
    const store = this.quickEdit();
    return store !== null &&
      this.roles().length > 0 &&
      (store.canEdit() || store.notice()?.kind === 'forbidden')
      ? store
      : null;
  });

  protected isLocked(role: TeamRole): boolean {
    return isNeverOff(role) || hasNoSwitch(role);
  }

  protected settingsOf(role: TeamRole) {
    return this.config()?.roles[role] ?? null;
  }
}
