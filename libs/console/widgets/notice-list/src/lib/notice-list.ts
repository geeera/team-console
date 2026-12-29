import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NoticeCard, noticeGroupsOf, NoticesStore } from '@console/entities/notice';
import { ProjectsStore } from '@console/entities/project';
import { TranslocoPipe, TranslocoPluralPipe } from '@console/shared/i18n';
import { Banner, Button, CopyCode, Icon, StateBlock } from '@console/shared/ui';
import { acceptRepositoryCommandOf, noticeProjectSlugsOf, type AccountNoticeDto } from '@shared/contracts';

/** Where a notice sends the owner to check who serves the project (UX note "Secondary link"). */
export const NOTICE_RUNNERS_URL = '/settings/runners';
/** Where a notice of a stop or a resume leads (#1559). */
export const NOTICE_STOP_URL = '/stop';

/**
 * The owner's notices (#793 slice 5, UX note "States"): loading, the inbox (unread first, a burst under one heading),
 * empty, and an error with Try again. A member is told the list is for owners rather than shown an empty inbox. Each
 * notice is marked read on its own or by opening the runners it points to; "Mark all as read" sits above the list
 * while anything is unread. A refresh that fails keeps the list and says so; a failed mark says so beside the list.
 */
@Component({
  selector: 'tc-notice-list',
  imports: [
    Banner,
    Button,
    CopyCode,
    Icon,
    NgTemplateOutlet,
    NoticeCard,
    RouterLink,
    StateBlock,
    TranslocoPipe,
    TranslocoPluralPipe,
  ],
  template: `
    @switch (store.status()) {
      @case ('ready') {
        @if (store.failure() !== null) {
          <div tc-banner tone="warning" data-testid="notices-refresh-failed">
            <tc-icon tc-banner-icon name="alert" />
            <p tc-banner-text>{{ 'notices.loadFailed' | transloco }}</p>
            <div tc-banner-actions>
              <button tc-button size="sm" type="button" [loading]="store.refreshing()" (click)="retry()">
                {{ 'ui.error.retry' | transloco }}
              </button>
            </div>
          </div>
        }
        @if (store.actionFailure() !== null) {
          <p class="notice-list__failure" role="alert" data-testid="notices-mark-failed">
            {{ 'notices.markFailed' | transloco }}
          </p>
        }
        @if (store.notices().length === 0) {
          <!-- #1423 O5: why it is empty, and the one place notices are about. -->
          <tc-state-block
            kind="empty"
            start
            icon="bell"
            data-testid="notices-empty"
            [title]="'notices.empty' | transloco"
            [description]="'notices.emptyHint' | transloco"
          >
            <a tc-button tc-state-action data-testid="notices-empty-runners" [routerLink]="runnersUrl">
              {{ 'notices.openRunners' | transloco }}
            </a>
          </tc-state-block>
        } @else {
          @if (store.hasUnread()) {
            <div class="notice-list__actions">
              <button
                tc-button
                type="button"
                data-testid="notices-mark-all"
                [loading]="store.isMarking()"
                (click)="markAll()"
              >
                {{ 'notices.markAllRead' | transloco }}
              </button>
            </div>
          }
          <div class="notice-list__groups" data-testid="notices-list">
            @for (group of groups(); track group.key) {
              @if (group.notices.length > 1) {
                <section class="notice-list__burst" [attr.aria-labelledby]="'notice-burst-' + group.key">
                  <h2 class="notice-list__burst-title" [id]="'notice-burst-' + group.key">
                    {{ 'notices.burst' | translocoPlural: group.notices.length }}
                  </h2>
                  <ul class="notice-list__items">
                    @for (notice of group.notices; track notice.id) {
                      <li>
                        <ng-container *ngTemplateOutlet="row; context: { $implicit: notice }" />
                      </li>
                    }
                  </ul>
                </section>
              } @else {
                <ul class="notice-list__items">
                  @for (notice of group.notices; track notice.id) {
                    <li>
                      <ng-container *ngTemplateOutlet="row; context: { $implicit: notice }" />
                    </li>
                  }
                </ul>
              }
            }
          </div>
        }
      }
      @case ('forbidden') {
        <tc-state-block
          kind="empty"
          icon="lock"
          data-testid="notices-forbidden"
          [title]="'notices.forbidden' | transloco"
        />
      }
      @case ('error') {
        <tc-state-block
          kind="error"
          data-testid="notices-error"
          [title]="'notices.loadFailedTitle' | transloco"
        >
          <button
            tc-button
            tc-state-action
            type="button"
            [loading]="store.status() === 'loading'"
            (click)="retry()"
          >
            {{ 'ui.error.retry' | transloco }}
          </button>
        </tc-state-block>
      }
      @default {
        <tc-state-block
          kind="loading"
          data-testid="notices-loading"
          [title]="'notices.loading' | transloco"
        />
      }
    }

    <ng-template #row let-notice>
      <tc-notice-card [notice]="notice" [projectNames]="projectNamesOf(notice)">
        @if (acceptCommandsOf(notice); as commands) {
          <dl tc-notice-commands class="notice-list__commands" data-testid="notice-accept-commands">
            @for (command of commands; track command.os) {
              <div>
                <dt>{{ 'notices.repositoryRefused.command' | transloco: { os: command.os } }}</dt>
                <dd>
                  <tc-copy-code
                    [code]="command.code"
                    [ariaLabel]="'notices.repositoryRefused.copyAria' | transloco: { os: command.os }"
                    [copyLabel]="'runners.enrol.copy' | transloco"
                    [copiedLabel]="'runners.enrol.copied' | transloco"
                    [failedNote]="'runners.enrol.copyFailed' | transloco"
                  />
                </dd>
              </div>
            }
          </dl>
        }
        <span tc-notice-actions class="notice-list__row-actions">
          @if (notice.kind === 'account.stop') {
            <a
              tc-button
              size="sm"
              data-testid="notice-open-stop"
              [routerLink]="stopUrl"
              (click)="open(notice)"
            >
              {{ 'notices.openStop' | transloco }}
            </a>
          } @else {
            <a tc-button size="sm" [routerLink]="runnersUrl" (click)="open(notice)">
              {{ 'notices.openRunners' | transloco }}
            </a>
          }
          @if (notice.readAt === null) {
            <button
              tc-button
              size="sm"
              type="button"
              variant="quiet"
              data-testid="notice-mark-read"
              [disabled]="store.isMarking()"
              (click)="markRead(notice)"
            >
              {{ 'notices.markRead' | transloco }}
            </button>
          }
        </span>
      </tc-notice-card>
    </ng-template>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
    }

    .notice-list__actions {
      display: flex;
      justify-content: flex-end;
    }

    .notice-list__groups,
    .notice-list__burst {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
    }

    .notice-list__items {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .notice-list__burst-title {
      margin: 0;
      font-size: var(--fs-sm);
      color: var(--text-2);
    }

    .notice-list__row-actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2);
    }

    .notice-list__commands {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
      margin: 0;
    }

    .notice-list__commands dt {
      font-size: var(--fs-sm);
      color: var(--text-2);
    }

    .notice-list__commands dd {
      margin: 0;
    }

    .notice-list__failure {
      margin: 0;
      color: var(--danger-text);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NoticeList {
  protected readonly store = inject(NoticesStore);
  private readonly projects = inject(ProjectsStore);

  protected readonly runnersUrl = NOTICE_RUNNERS_URL;
  protected readonly stopUrl = NOTICE_STOP_URL;
  protected readonly groups = computed(() => noticeGroupsOf(this.store.notices()));

  /** The console's name for each project the notice names, or its slug (archived, or not in this console's list). */
  protected projectNamesOf(notice: AccountNoticeDto): readonly string[] {
    return noticeProjectSlugsOf(notice.payload).map(
      (slug) => this.projects.bySlug(slug)?.displayName ?? slug,
    );
  }

  /**
   * What the computer's admin runs to accept the repository the project has now (#1612), per system since a notice names
   * no runner; `null` for another kind and for a project this console does not list.
   */
  protected acceptCommandsOf(
    notice: AccountNoticeDto,
  ): readonly { readonly os: string; readonly code: string }[] | null {
    const [slug] = noticeProjectSlugsOf(notice.payload);
    const project = slug === undefined ? undefined : this.projects.bySlug(slug);
    if (notice.kind !== 'runner.repository_refused' || project === undefined || project === null) {
      return null;
    }
    const mac = acceptRepositoryCommandOf('mac', project.slug, project.repo);
    const linux = acceptRepositoryCommandOf('linux', project.slug, project.repo);
    return mac === null || linux === null
      ? null
      : [
          { os: 'macOS', code: mac },
          { os: 'Linux', code: linux },
        ];
  }

  protected retry(): void {
    void this.store.refresh();
  }

  protected markRead(notice: AccountNoticeDto): void {
    void this.store.markRead(notice.id);
  }

  /** Following the notice's link is opening it (UX note "Mark-as-read happens on opening the notice"). */
  protected open(notice: AccountNoticeDto): void {
    if (notice.readAt === null) {
      void this.store.markRead(notice.id);
    }
  }

  protected markAll(): void {
    void this.store.markAllRead();
  }
}
