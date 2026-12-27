import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LocalDayPipe, LocalTimePipe, TranslocoPipe, TranslocoPluralPipe } from '@console/shared/i18n';
import { Icon } from '@console/shared/ui';
import type { JobHeldDto } from '@shared/contracts';
import { jobHeldLineOf } from './job-held.model';

/**
 * Why a queued job waits (#1326 UX §6.1): an hourglass, the reason in words, and for the account owner «Подробнее»
 * to the limits page. Inline content: the caller's slot (a note line, a ledger value) decides the block around it.
 * Never colour alone: the icon is decorative and the words carry the state.
 */
@Component({
  selector: 'tc-job-held-line',
  imports: [Icon, LocalDayPipe, LocalTimePipe, RouterLink, TranslocoPipe, TranslocoPluralPipe],
  template: `
    <tc-icon class="held__icon" name="hourglass" size="sm" />
    <span class="held__text">
      @if (line().count !== null) {
        {{ line().key | translocoPlural: line().count ?? 0 : { runner: line().runner } }}
      } @else if (line().until; as until) {
        {{ line().key | transloco: { time: (until | localTime), day: (until | localDay) } }}
      } @else {
        {{ line().key | transloco }}
      }
    </span>
    @if (moreLink(); as link) {
      <a class="held__more" data-testid="job-held-more" [routerLink]="link">{{
        'jobs.hold.more' | transloco
      }}</a>
    }
  `,
  styles: `
    /* Inline flow, not flex: in a narrow ledger value the hourglass stays on the text's first line (mock §6.2.3). */
    :host {
      display: inline;
      color: var(--text-2);
      font-size: var(--fs-sm);
    }

    .held__icon {
      display: inline-flex;
      vertical-align: text-bottom;
      margin-inline-end: var(--space-1);
      color: var(--warning-text);
    }

    .held__more {
      margin-inline-start: var(--space-2);
      color: var(--accent-text);
      font-weight: var(--fw-semibold);
    }
  `,
  host: {
    'data-testid': 'job-held',
    '[attr.data-reason]': 'held().reason',
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class JobHeldLine {
  readonly held = input.required<JobHeldDto>();
  /** The account owner: the server sent them the runner and the number; only they get «Подробнее». */
  readonly isOwner = input(false);
  /** The name of `held.runnerId`, as the caller knows the account's runners. */
  readonly runnerName = input('');
  /** The moment the caller judges "today" against. */
  readonly nowMs = input.required<number>();
  /** Router commands of the limits page; the caller knows the routes, an entity does not. */
  readonly limitsLink = input<readonly string[] | null>(null);

  /** The limits explain every wait but a stop, which the banner on every screen explains. */
  protected readonly moreLink = computed(() =>
    this.isOwner() && this.held().reason !== 'account-stopped' ? this.limitsLink() : null,
  );
  protected readonly line = computed(() => jobHeldLineOf(this.held(), this.runnerName(), this.nowMs()));
}
