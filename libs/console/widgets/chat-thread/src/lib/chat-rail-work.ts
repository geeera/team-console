import { ChangeDetectionStrategy, Component, computed, effect, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { OrchestrationRunStore } from '@console/entities/orchestration';
import { projectBoardRouteOf } from '@console/entities/project';
import { NetworkStatus } from '@console/shared/api';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, Icon, List, ListRow, StateBlock } from '@console/shared/ui';
import { railWorkOf } from './chat-rail.model';

let nextRailId = 0;

/**
 * The chat's second rail (#1643, design 1618 §Chat): «В работе» — the team run's one sentence and its live tasks,
 * from the same store the run view reads (`GET …/orchestration/run`, polled while the page is visible), and the link
 * to the board. Empty, it says so in one line. A failed refresh keeps the last story (the store's rule); only a
 * failed first read shows the error, and the conversation beside it never notices either.
 */
@Component({
  selector: 'tc-chat-rail-work',
  imports: [Button, Icon, List, ListRow, RouterLink, StateBlock, TranslocoPipe],
  providers: [OrchestrationRunStore],
  template: `
    <aside
      class="rail"
      data-testid="chat-rail-work"
      [attr.aria-labelledby]="titleId"
      [attr.data-state]="store.status()"
    >
      <h2 class="rail__title tc-kicker" [id]="titleId">{{ 'chat.rail.work.title' | transloco }}</h2>
      @switch (store.status()) {
        @case ('loading') {
          <tc-state-block kind="loading" compact data-testid="chat-rail-work-loading" />
        }
        @case ('idle') {
          <tc-state-block kind="loading" compact data-testid="chat-rail-work-loading" />
        }
        @case ('error') {
          <tc-state-block
            kind="error"
            compact
            data-testid="chat-rail-work-error"
            [title]="'chat.rail.work.failed' | transloco"
          >
            <button
              tc-button
              tc-state-action
              size="sm"
              variant="quiet"
              type="button"
              (click)="store.refresh()"
            >
              {{ 'ui.error.retry' | transloco }}
            </button>
          </tc-state-block>
        }
        @default {
          @if (work().isEmpty) {
            <p class="rail__none" data-testid="chat-rail-work-empty">
              {{ 'chat.rail.work.empty' | transloco }}
            </p>
          } @else {
            @if (work().line; as line) {
              <p class="rail__line" data-testid="chat-rail-work-line">
                {{ line.key | transloco: line.params }}
              </p>
            }
            @if (work().rows.length > 0) {
              <tc-list plain class="rail__list" [attr.aria-labelledby]="titleId">
                @for (row of work().rows; track row.key) {
                  <tc-list-row [link]="row.link" align="start" data-testid="chat-rail-job">
                    <span tc-row-title>
                      @if (row.kind === 'review') {
                        {{
                          'run.child.review'
                            | transloco: { role: row.roleKey ? (row.roleKey | transloco) : '' }
                        }}
                      } @else {
                        {{ 'run.child.task' | transloco: { item: row.items.join(', #') } }}
                      }
                    </span>
                    <span tc-row-subtitle>
                      @if (row.kind === 'task' && row.roleKey; as roleKey) {
                        {{ roleKey | transloco }} ·
                      }
                      {{ row.stateKey | transloco }}
                      @if (row.prNumber; as pr) {
                        · {{ 'run.child.pr' | transloco: { n: pr } }}
                      }
                    </span>
                  </tc-list-row>
                }
              </tc-list>
            }
          }
          <a class="rail__more" data-testid="chat-rail-work-board" [routerLink]="boardLink()">
            {{ 'chat.rail.work.board' | transloco }}
          </a>
        }
      }
      @if (isOffline()) {
        <p class="rail__line" data-testid="chat-rail-offline">
          <tc-icon name="offline" size="sm" />{{ 'chat.rail.offline' | transloco }}
        </p>
      }
    </aside>
  `,
  styleUrl: './chat-rail.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-chat-rail' },
})
export class ChatRailWork {
  protected readonly store = inject(OrchestrationRunStore);
  private readonly network = inject(NetworkStatus);

  readonly slug = input.required<string>();

  protected readonly titleId = `tc-chat-rail-work-${String(nextRailId++)}`;
  /** The run as of its last read: the store's own moment, not a ticking clock (the run view's rule). */
  protected readonly work = computed(() =>
    railWorkOf(this.store.run(), this.slug(), this.store.readAt()?.getTime() ?? Date.now()),
  );
  protected readonly boardLink = computed(() => projectBoardRouteOf(this.slug()));
  protected readonly isOffline = computed(() => !this.network.online());

  constructor() {
    effect((onCleanup) => onCleanup(this.store.watch(this.slug())));
  }
}
