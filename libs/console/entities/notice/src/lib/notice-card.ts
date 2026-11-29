import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { LocalDayPipe, LocalTimePipe, TranslocoPipe } from '@console/shared/i18n';
import { Icon, StatusCard } from '@console/shared/ui';
import type { AccountNoticeDto } from '@shared/contracts';
import { isUnreadNotice } from './notice.model';

let nextCardId = 0;

/**
 * One owner notice (#793 slice 5, UX note "Copy"): a title by what made the account-wide runners serve the project,
 * the body with the project's name and how many runners, and when it happened. Unread is a bold title, the warning
 * edge and a word for assistive tech; read is regular weight and neutral. The project name is interpolated only.
 * Actions are projected (`[tc-notice-actions]`).
 */
@Component({
  selector: 'tc-notice-card',
  imports: [Icon, LocalDayPipe, LocalTimePipe, StatusCard, TranslocoPipe],
  template: `
    <article
      tc-status-card
      [tone]="isUnread() ? 'warning' : 'neutral'"
      [attr.aria-labelledby]="titleId"
      [attr.data-read]="isUnread() ? 'false' : 'true'"
      data-testid="notice-card"
    >
      <div tc-status-card-row>
        <span tc-status-card-mark aria-hidden="true"><tc-icon name="stack" size="sm" /></span>
        <div tc-status-card-who>
          <h3 tc-status-card-title class="notice-card__title" [id]="titleId">
            @if (isUnread()) {
              <span class="tc-sr-only">{{ 'notices.unread' | transloco }}: </span>
            }
            {{ 'notices.kind.' + notice().payload.trigger + '.title' | transloco }}
          </h3>
          <p tc-status-card-meta>
            <time [attr.datetime]="notice().createdAt">{{
              'notices.at'
                | transloco: { day: notice().createdAt | localDay, time: notice().createdAt | localTime }
            }}</time>
          </p>
        </div>
      </div>
      <p tc-status-card-body dir="auto" data-testid="notice-body">
        {{ 'notices.body' | transloco: { project: projectName(), n: notice().payload.runnerCount } }}
      </p>
      <div tc-status-card-actions class="notice-card__actions">
        <ng-content select="[tc-notice-actions]" />
      </div>
    </article>
  `,
  styles: `
    .notice-card__title {
      font-weight: var(--fw-bold);
    }

    [data-read='true'] .notice-card__title {
      font-weight: var(--fw-regular);
    }

    .notice-card__actions:empty {
      display: none;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NoticeCard {
  readonly notice = input.required<AccountNoticeDto>();
  /** What the owner calls the project; the slug when the console does not know it (archived, another account). */
  readonly projectName = input.required<string>();

  protected readonly titleId = `tc-notice-card-${nextCardId++}`;
  protected readonly isUnread = computed(() => isUnreadNotice(this.notice()));
}
