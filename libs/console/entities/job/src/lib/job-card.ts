import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  LocalDayPipe,
  LocalTimePipe,
  LocalWhenPipe,
  localUsdOf,
  TranslocoPipe,
  TranslocoService,
} from '@console/shared/i18n';
import {
  Chip,
  Icon,
  Ledger,
  LedgerRow,
  StatusCard,
  type ChipTone,
  type StatusCardTone,
} from '@console/shared/ui';
import { finishCostOf, type JobDto, type JobEventDto, type JobState } from '@shared/contracts';
import { JobEventTail } from './job-event-tail';
import { JobHeldLine } from './job-held-line';
import { heldOf } from './job-held.model';
import {
  cancelledByStopAt,
  isActionsSetupFailure,
  isCancelledByStop,
  isRefusedJob,
  jobStateIconOf,
  jobStateKeyOf,
  jobSummaryOf,
} from './job.model';

const TONES: Readonly<Record<JobState, StatusCardTone & ChipTone>> = {
  queued: 'neutral',
  claimed: 'warning',
  running: 'warning',
  finished: 'success',
  failed: 'danger',
  lost: 'danger',
  cancelled: 'neutral',
};

let nextCardId = 0;

/**
 * One job of the project's queue (#464, ADR 0008 row 2-E): its kind and state, the runner that holds it (named by the
 * caller, who knows the account's runners), when it was queued, started and ended, an ended job's summary and the
 * tail of its events. Runner text (event lines, the summary) is plain text, interpolated only, never markup.
 */
@Component({
  selector: 'tc-job-card',
  imports: [
    Chip,
    Icon,
    JobEventTail,
    JobHeldLine,
    Ledger,
    LedgerRow,
    LocalDayPipe,
    LocalTimePipe,
    LocalWhenPipe,
    RouterLink,
    StatusCard,
    TranslocoPipe,
  ],
  template: `
    <article
      tc-status-card
      [tone]="tone()"
      [live]="job().state === 'running'"
      [attr.aria-labelledby]="titleId"
      data-testid="job-card"
      [attr.data-state]="job().state"
      [attr.data-kind]="job().kind"
    >
      <div tc-status-card-row>
        <span tc-status-card-mark aria-hidden="true"><tc-icon [name]="mark()" size="sm" /></span>
        <div tc-status-card-who>
          <h3 tc-status-card-title [id]="titleId">{{ 'jobs.kind.' + job().kind | transloco }}</h3>
          <p tc-status-card-meta>
            <tc-chip [tone]="tone()" data-testid="job-state">{{ stateKey() | transloco }}</tc-chip>
          </p>
        </div>
      </div>
      <dl tc-ledger class="job-card__facts">
        <div tc-ledger-row [label]="'jobs.card.runner' | transloco">
          @if (job().runnerId !== null) {
            <span data-testid="job-runner" dir="auto">{{ runnerName() }}</span>
          } @else if (held(); as hold) {
            <!-- #1326 UX §6.2.3: a held job's «Раннер» value is why it waits. -->
            <span data-testid="job-runner">
              <tc-job-held-line
                [held]="hold"
                [isOwner]="isOwner()"
                [runnerName]="heldRunnerName()"
                [nowMs]="nowMs()"
                [limitsLink]="limitsLink()"
              />
            </span>
          } @else if (job().state === 'queued') {
            <span data-testid="job-runner">{{ 'jobs.card.waitingForRunner' | transloco }}</span>
          } @else {
            <span data-testid="job-runner">{{ 'jobs.card.noRunner' | transloco }}</span>
          }
        </div>
        <div tc-ledger-row [label]="'jobs.card.queuedAt' | transloco">
          <time [attr.datetime]="job().createdAt"
            >{{ job().createdAt | localDay }}, {{ job().createdAt | localTime }}</time
          >
        </div>
        @if (job().startedAt; as started) {
          <div tc-ledger-row [label]="'jobs.card.startedAt' | transloco">
            <time [attr.datetime]="started">{{ started | localDay }}, {{ started | localTime }}</time>
          </div>
        }
        @if (job().finishedAt; as finished) {
          <div tc-ledger-row [label]="'jobs.card.finishedAt' | transloco">
            <time [attr.datetime]="finished">{{ finished | localDay }}, {{ finished | localTime }}</time>
          </div>
        }
        @if (cost(); as usd) {
          <div tc-ledger-row [label]="'cost.label' | transloco">
            <span class="job-card__cost" data-testid="job-cost">{{ usd }}</span>
          </div>
        }
        @if (stoppedAt(); as at) {
          <div tc-ledger-row [label]="'jobs.card.summary' | transloco">
            <span data-testid="job-stopped">{{
              'jobs.card.stopped' | transloco: { when: (at | localWhen) }
            }}</span>
          </div>
        }
        @if (job().attempt > 1) {
          <div tc-ledger-row [label]="'jobs.card.attempt' | transloco">{{ job().attempt }}</div>
        }
        @if (summary(); as text) {
          <div tc-ledger-row [label]="'jobs.card.summary' | transloco">
            <span data-testid="job-summary" dir="auto">{{ text }}</span>
          </div>
        }
      </dl>
      @if (setupLinkShown() && actionsSetupLink(); as commands) {
        <a class="job-card__setup" data-testid="job-actions-setup" [routerLink]="commands">
          {{ 'jobs.card.checkActionsSetup' | transloco }}<tc-icon name="chevron-right" size="sm" />
        </a>
      }
      @if (events().length > 0) {
        <tc-job-event-tail [events]="events()" />
      } @else if (isHeld()) {
        <p tc-status-card-body class="job-card__note" data-testid="job-events-none">
          {{ 'jobs.card.noEvents' | transloco }}
        </p>
      }
      @if (eventsFailed()) {
        <p tc-status-card-body class="job-card__note" role="status" data-testid="job-events-failed">
          {{ 'jobs.card.eventsFailed' | transloco }}
        </p>
      }
    </article>
  `,
  styles: `
    .job-card__note {
      color: var(--text-2);
    }

    .job-card__note {
      margin: 0;
    }

    .job-card__cost {
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
    }

    .job-card__setup {
      display: inline-flex;
      align-items: center;
      gap: var(--space-1);
      min-height: var(--control-h);
      color: var(--accent-text);
      font-size: var(--fs-sm);
      font-weight: var(--fw-semibold);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class JobCard {
  readonly job = input.required<JobDto>();
  /** The holding runner's name as the caller knows it; the card shows nothing about runners it was not given. */
  readonly runnerName = input<string>('');
  readonly events = input<readonly JobEventDto[]>([]);
  /** The last events read failed: the log shown may be behind. */
  readonly eventsFailed = input(false);
  /** Router commands of the project's Actions setup page; the caller knows the routes, an entity does not. */
  readonly actionsSetupLink = input<readonly string[] | null>(null);
  /** #1326: the reader owns the account — the held line then names the runner and links the limits page. */
  readonly isOwner = input(false);
  /** The name of the runner a held job waits for (`held.runnerId`), as the caller knows the account's runners. */
  readonly heldRunnerName = input('');
  /** Router commands of the limits page, for the owner's «Подробнее». */
  readonly limitsLink = input<readonly string[] | null>(null);
  /** The moment the held line judges "today" against; the card's creation unless the caller ticks it. */
  readonly nowMs = input(Date.now());
  /** The caller owns the account (#1326): a finished job's cost shows; money is the owner's (ADR 0013). */
  readonly showsCost = input(false);

  private readonly transloco = inject(TranslocoService);

  protected readonly titleId = `tc-job-card-${nextCardId++}`;
  protected readonly tone = computed(() => (isRefusedJob(this.job()) ? 'neutral' : TONES[this.job().state]));
  protected readonly stateKey = computed(() => jobStateKeyOf(this.job()));
  protected readonly mark = computed(() => jobStateIconOf(this.job()));
  protected readonly isHeld = computed(
    () => this.job().state === 'claimed' || this.job().state === 'running',
  );
  protected readonly setupLinkShown = computed(() => isActionsSetupFailure(this.job()));
  protected readonly summary = computed(() => jobSummaryOf(this.job()));
  protected readonly stoppedAt = computed(() => cancelledByStopAt(this.job()));
  protected readonly held = computed(() => heldOf(this.job()));
  /** A finished job's reported cost, in the language's money form; `null` hides the row. */
  protected readonly cost = computed(() => {
    const job = this.job();
    const metrics = job.result?.['metrics'];
    const isStopped = isCancelledByStop(job);
    if (!this.showsCost() || (job.state !== 'finished' && !isStopped)) {
      return null;
    }
    const usd =
      typeof metrics === 'object' && metrics !== null
        ? finishCostOf(metrics as Record<string, unknown>)
        : null;
    if (usd !== null) {
      return localUsdOf(usd, this.transloco.getActiveLang());
    }
    // It ran and was cut off before its computer said what it cost: unknown, never free.
    return isStopped && job.startedAt !== null ? this.transloco.translate('jobs.card.costUnknown') : null;
  });
}
