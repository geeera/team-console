import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { LocalDayPipe, LocalTimePipe, TranslocoPipe } from '@console/shared/i18n';
import { Icon, StatusCard, type IconName } from '@console/shared/ui';
import type { AccountNoticeDto } from '@shared/contracts';
import { isUnreadNotice } from './notice.model';

let nextCardId = 0;

/** The body's copy key and its parameters, by the notice's kind. */
interface NoticeBody {
  readonly key: string;
  readonly params: Readonly<Record<string, string | number>>;
}

/**
 * One owner notice (#793 slice 5, UX note "Copy"): a title by what made the account-wide runners serve the project,
 * the body with the project's name and how many runners, and when it happened. A `runner.scope_widened` notice
 * (#1085: a runner enrolled with, or re-scoped to, every project) names the projects it now serves instead, and how
 * many more past the listed ones; an `account.stop` notice (#1559) names no project; a
 * `runner.repository_refused` one (#1612) says what the runner refused and what to do. Unread is a bold title, the warning
 * edge and a word for assistive tech; read is regular weight and neutral. The project name is interpolated only.
 * Actions are projected (`[tc-notice-actions]`), and so are the commands of a notice that has some
 * (`[tc-notice-commands]`).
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
        <span tc-status-card-mark aria-hidden="true"><tc-icon [name]="icon()" size="sm" /></span>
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
        {{ body().key | transloco: body().params }}
      </p>
      <ng-content select="[tc-notice-commands]" />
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
  /**
   * What the owner calls each project the notice names, in the payload's order (`noticeProjectSlugsOf`); a slug when
   * the console does not know it (archived, another account).
   */
  readonly projectNames = input.required<readonly string[]>();

  protected readonly titleId = `tc-notice-card-${nextCardId++}`;
  protected readonly isUnread = computed(() => isUnreadNotice(this.notice()));
  protected readonly icon = computed((): IconName => {
    switch (this.notice().payload.trigger) {
      case 'stopped':
        return 'stop';
      case 'resumed':
        return 'play';
      case 'repository-changed':
      case 'repository-owner-changed':
        return 'lock';
      default:
        return 'stack';
    }
  });
  protected readonly body = computed((): NoticeBody => {
    const payload = this.notice().payload;
    const names = this.projectNames();
    if ('projectSlug' in payload && !('runnerCount' in payload)) {
      return {
        key: `notices.repositoryRefused.${payload.trigger}`,
        params: { project: names[0] ?? payload.projectSlug },
      };
    }
    if ('projectSlug' in payload) {
      return {
        key: 'notices.body',
        params: { project: names[0] ?? payload.projectSlug, n: payload.runnerCount },
      };
    }
    if (!('projectSlugs' in payload)) {
      return { key: `notices.accountStop.${payload.trigger}`, params: {} };
    }
    const listed = names.length > 0 ? names : payload.projectSlugs;
    const more = payload.projectCount - listed.length;
    const projects = listed.join(', ');
    return more > 0
      ? { key: 'notices.widened.bodyMore', params: { projects, more } }
      : { key: 'notices.widened.body', params: { projects } };
  });
}
