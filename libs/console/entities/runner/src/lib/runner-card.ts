import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { LocalDayPipe, LocalTimePipe, TranslocoPipe, TranslocoPluralPipe } from '@console/shared/i18n';
import {
  Chip,
  Icon,
  Ledger,
  LedgerRow,
  LiveDot,
  StatusCard,
  type ChipTone,
  type IconName,
  type StatusCardTone,
} from '@console/shared/ui';
import { actionsRunIdOf, type RunnerDto, type RunnerServedProjectDto } from '@shared/contracts';
import { runnerPresenceOf, type RunnerPresence } from './runner.model';

const TONES: Readonly<Record<RunnerPresence, StatusCardTone & ChipTone>> = {
  online: 'success',
  offline: 'neutral',
  'never-seen': 'neutral',
  suspect: 'warning',
  paused: 'warning',
  revoked: 'danger',
};

const MARKS: Readonly<Record<RunnerPresence, IconName>> = {
  online: 'check',
  offline: 'clock',
  'never-seen': 'clock',
  suspect: 'alert',
  paused: 'pause',
  revoked: 'x',
};

let nextCardId = 0;

/**
 * One enrolled runner on Settings › Runners (#464, ADR 0008 row 2-E): its name and presence — with why and until when
 * it is paused (#571) — then backend, version (flagged below the environment's minimum), when it was last seen (local
 * time), host and its scope (#775): every project of the account, or the chosen list, with the projects it serves now
 * and a mark on each its credential cannot serve (`fit`), a note when no enroller is recorded (#827) and one when D3
 * holds projects back for want of a recorded creator or enroller (#799). Text from
 * the runner (name, hostname, os) is interpolated only. Actions are projected (`[tc-runner-actions]`).
 */
@Component({
  selector: 'tc-runner-card',
  imports: [
    Chip,
    Icon,
    Ledger,
    LedgerRow,
    LiveDot,
    LocalDayPipe,
    LocalTimePipe,
    StatusCard,
    TranslocoPipe,
    TranslocoPluralPipe,
  ],
  template: `
    <article
      tc-status-card
      class="runner-card"
      [class.runner-card--offline]="presence() === 'offline'"
      [tone]="tone()"
      [attr.aria-labelledby]="titleId"
      data-testid="runner-card"
    >
      <div tc-status-card-row>
        <span tc-status-card-mark aria-hidden="true"><tc-icon [name]="mark()" size="sm" /></span>
        <div tc-status-card-who>
          <h3 tc-status-card-title class="runner-card__title" [id]="titleId" dir="auto">
            @if (actionsRun(); as run) {
              {{ 'runners.card.actionsRun' | transloco: { run } }}
            } @else {
              {{ runner().name }}
            }
          </h3>
          <p tc-status-card-meta class="runner-card__chips">
            <tc-chip class="runner-card__presence" [tone]="tone()" data-testid="runner-presence">
              @if (presence() === 'online') {
                <tc-live-dot class="tc-pult-only" tone="success" data-testid="runner-live" />
              }
              {{ 'runners.presence.' + presenceKey() | transloco }}</tc-chip
            >
            @if (runner().belowMinimum && runner().revokedAt === null) {
              <tc-chip tone="warning" data-testid="runner-behind">{{
                'runners.card.behind' | transloco
              }}</tc-chip>
            }
          </p>
        </div>
      </div>
      @if (runner().suspect; as suspect) {
        <p tc-status-card-body class="runner-card__note" data-testid="runner-suspect">
          {{
            'runners.card.suspect.' + suspect.reason
              | transloco: { day: suspect.at | localDay, time: suspect.at | localTime }
          }}
        </p>
      }
      @if (enrollerNote(); as note) {
        <p
          tc-status-card-body
          class="runner-card__note"
          data-testid="runner-enroller"
          [attr.data-state]="runner().enroller"
        >
          {{ note | transloco }}
        </p>
      }
      @if (unattributedNote(); as note) {
        <p
          tc-status-card-body
          class="runner-card__note"
          data-testid="runner-unattributed"
          [attr.data-kind]="note.kind"
        >
          {{ note.key | translocoPlural: note.n }}
        </p>
      }
      @if (runner().pause; as pause) {
        <p
          tc-status-card-body
          class="runner-card__note"
          data-testid="runner-pause"
          [attr.data-reason]="pause.reason"
        >
          {{ 'runners.card.pause.' + pause.reason | transloco }}
          <time [attr.datetime]="pause.until">{{
            'runners.card.pauseUntil'
              | transloco: { day: pause.until | localDay, time: pause.until | localTime }
          }}</time>
        </p>
      }
      <dl tc-ledger class="runner-card__facts">
        <div tc-ledger-row [label]="'runners.card.backend' | transloco">
          {{ 'runners.backend.' + runner().isolation | transloco }}
          @if (runner().hosted) {
            · {{ 'runners.card.hosted' | transloco }}
          }
        </div>
        <div tc-ledger-row [label]="'runners.card.version' | transloco">
          <span data-testid="runner-version">{{ runner().version }}</span>
          @if (runner().belowMinimum && minimumVersion(); as minimum) {
            · {{ 'runners.card.minimum' | transloco: { version: minimum } }}
          }
          @if (runner().pinnedVersion; as pinned) {
            · {{ 'runners.card.pinned' | transloco: { version: pinned } }}
          }
        </div>
        <div tc-ledger-row [label]="'runners.card.lastSeen' | transloco">
          @if (runner().lastSeenAt; as seen) {
            <time [attr.datetime]="seen" data-testid="runner-last-seen"
              >{{ seen | localDay }}, {{ seen | localTime }}</time
            >
            @if (runner().lastSeenCountry; as country) {
              · {{ country }}
            }
          } @else {
            {{ 'runners.card.neverSeen' | transloco }}
          }
        </div>
        <div tc-ledger-row [label]="'runners.card.host' | transloco">
          <!-- One inline run: as separate flex items the ledger's gap doubled the space after the name (#1145 X9). -->
          <span
            ><span dir="auto">{{ runner().host.hostname }}</span> · {{ runner().host.os }}/{{
              runner().host.arch
            }}
            @if (runner().capabilities.local) {
              · {{ 'runners.card.local' | transloco }}
            }
          </span>
        </div>
        <div tc-ledger-row [label]="'runners.card.projects' | transloco">
          @if (runner().projectScope === 'all') {
            <span data-testid="runner-scope">{{ 'runners.card.scopeAll' | transloco }}</span>
            @if (runner().servedProjects.length > 0) {
              ·
              <span data-testid="runner-projects">{{
                'runners.card.scopeAllNow' | transloco: { projects: servedSlugs() }
              }}</span>
            } @else if (runner().revokedAt === null) {
              · <span data-testid="runner-projects">{{ 'runners.card.scopeAllNone' | transloco }}</span>
            }
          } @else if (runner().allowedProjects.length > 0) {
            <span data-testid="runner-projects">{{ runner().allowedProjects.join(', ') }}</span>
          } @else {
            <span data-testid="runner-projects">{{ 'runners.card.noProjects' | transloco }}</span>
          }
          @for (project of unfit(); track project.slug) {
            <tc-chip tone="warning" data-testid="runner-unfit" [attr.data-slug]="project.slug">{{
              'runners.card.unfit.' + project.accessSource | transloco: { project: project.slug }
            }}</tc-chip>
          }
        </div>
        @if (runner().revokedAt; as revoked) {
          <div tc-ledger-row [label]="'runners.card.revokedAt' | transloco">
            <time [attr.datetime]="revoked">{{ revoked | localDay }}, {{ revoked | localTime }}</time>
          </div>
        }
      </dl>
      <div tc-status-card-actions class="runner-card__actions">
        <ng-content select="[tc-runner-actions]" />
      </div>
    </article>
  `,
  styles: `
    .runner-card__title {
      overflow-wrap: anywhere;
    }

    .runner-card__chips {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-1);
    }

    .runner-card__note {
      margin: 0;
      color: var(--warning-text);
    }

    .runner-card__actions:empty {
      display: none;
    }

    /* «Пульт» (#1183): a runner that went away is drawn dashed, its presence in warning ink. Paper Desk keeps it plain. */
    :host-context([data-skin='pult']) .runner-card--offline {
      border-style: dashed;
      border-color: var(--warning-text);
    }

    :host-context([data-skin='pult']) .runner-card--offline [tc-status-card-mark],
    :host-context([data-skin='pult']) .runner-card--offline .runner-card__presence {
      color: var(--warning-text);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RunnerCard {
  readonly runner = input.required<RunnerDto>();
  /** The environment's `RUNNER_MINIMUM_VERSION`, quoted beside a runner below it. */
  readonly minimumVersion = input<string | null>(null);

  protected readonly titleId = `tc-runner-card-${nextCardId++}`;
  protected readonly presence = computed(() => runnerPresenceOf(this.runner()));
  /** #668: an ephemeral GitHub Actions identity is named by its run, `actions:<run id>` in the row. */
  protected readonly actionsRun = computed(() => {
    const runner = this.runner();
    return runner.isolation === 'actions-ephemeral' ? actionsRunIdOf(runner.name) : null;
  });
  protected readonly presenceKey = computed(() =>
    this.presence() === 'never-seen' ? 'neverSeen' : this.presence(),
  );
  protected readonly servedSlugs = computed(() =>
    this.runner()
      .servedProjects.map((project) => project.slug)
      .join(', '),
  );
  /** Projects the runner serves but its declared credential cannot run: the owner sees it here, not at the first claim. */
  protected readonly unfit = computed((): readonly RunnerServedProjectDto[] =>
    this.runner().servedProjects.filter((project) => !project.fit),
  );
  /** #827: a runner from before enrollers were recorded; the page projects the claim action when it is `claimable`. */
  protected readonly enrollerNote = computed(() => {
    const state = this.runner().enroller;
    return state === 'unrecorded' || state === 'claimable' ? `runners.card.enroller.${state}` : null;
  });
  /**
   * #799: projects D3 holds back because nobody is recorded as their creator, or as this runner's enroller (rows from
   * before 0036 that 0048 could not attribute). Worded by which side is missing: a runner with no enroller is re-enrolled,
   * an unattributed project is chosen explicitly by the enroller.
   */
  protected readonly unattributedNote = computed(() => {
    const runner = this.runner();
    if (runner.revokedAt !== null || runner.unattributedProjects === 0) {
      return null;
    }
    const kind = runner.enroller === 'unrecorded' || runner.enroller === 'claimable' ? 'runner' : 'projects';
    return { kind, key: `runners.card.unattributed.${kind}`, n: runner.unattributedProjects };
  });
  protected readonly tone = computed(() => TONES[this.presence()]);
  protected readonly mark = computed(() => MARKS[this.presence()]);
}
