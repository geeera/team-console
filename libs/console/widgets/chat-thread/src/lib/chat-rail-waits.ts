import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { projectQuestionsRouteOf } from '@console/entities/project';
import { QuestionsApi, type QuestionItem } from '@console/entities/question';
import { NetworkStatus } from '@console/shared/api';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, Icon, List, ListRow, StateBlock } from '@console/shared/ui';
import type { NeedsYouProjectRef } from '@shared/contracts';
import { railQuestionsOf } from './chat-rail.model';

let nextRailId = 0;

/**
 * The chat's first rail (#1643, design 1618 §Chat): «Ждут вашего решения» — the project's first three questions from
 * the same read the Questions section makes (`GET …/questions`, once per project, again when the network returns),
 * a link to all of them, or the one line that nothing waits. Its loading, failed and offline states are its own:
 * a rail that cannot read never touches the conversation beside it.
 */
@Component({
  selector: 'tc-chat-rail-waits',
  imports: [Button, Icon, List, ListRow, RouterLink, StateBlock, TranslocoPipe],
  template: `
    <aside
      class="rail"
      data-testid="chat-rail-waits"
      [attr.aria-labelledby]="titleId"
      [attr.data-state]="state()"
    >
      <h2 class="rail__title tc-kicker" [id]="titleId">{{ 'chat.rail.waits.title' | transloco }}</h2>
      @switch (state()) {
        @case ('loading') {
          <tc-state-block kind="loading" compact data-testid="chat-rail-waits-loading" />
        }
        @case ('error') {
          <tc-state-block
            kind="error"
            compact
            data-testid="chat-rail-waits-error"
            [title]="'chat.rail.waits.failed' | transloco"
          >
            <button tc-button tc-state-action size="sm" variant="quiet" type="button" (click)="load()">
              {{ 'ui.error.retry' | transloco }}
            </button>
          </tc-state-block>
        }
        @default {
          @if (rows().length === 0) {
            <p class="rail__none" data-testid="chat-rail-waits-empty">
              {{ 'chat.rail.waits.empty' | transloco }}
            </p>
          } @else {
            <tc-list plain class="rail__list" [attr.aria-labelledby]="titleId">
              @for (row of rows(); track row.number) {
                <tc-list-row [link]="row.link" align="start" data-testid="chat-rail-question">
                  <span tc-row-title>{{ row.title }}</span>
                  <span tc-row-subtitle>{{ row.sectionKey | transloco }} · #{{ row.number }}</span>
                </tc-list-row>
              }
            </tc-list>
            <a class="rail__more" data-testid="chat-rail-waits-all" [routerLink]="allLink()">
              {{ 'chat.rail.waits.all' | transloco: { n: items().length } }}
            </a>
          }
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
export class ChatRailWaits {
  private readonly api = inject(QuestionsApi);
  private readonly network = inject(NetworkStatus);

  readonly project = input.required<NeedsYouProjectRef>();

  protected readonly titleId = `tc-chat-rail-waits-${String(nextRailId++)}`;
  protected readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly items = signal<readonly QuestionItem[]>([]);
  protected readonly rows = computed(() => railQuestionsOf(this.items(), this.project().slug));
  protected readonly allLink = computed(() => projectQuestionsRouteOf(this.project().slug));
  protected readonly isOffline = computed(() => !this.network.online());
  private ticket = 0;

  constructor() {
    effect(() => {
      // Tracks the project alone: a load must not re-run on its own state changes.
      const project = this.project();
      untracked(() => void this.load(project));
    });
    // The network came back: a rail that failed offline reads again on its own.
    let wasOnline = untracked(() => this.network.online());
    effect(() => {
      const online = this.network.online();
      if (online && !wasOnline && untracked(() => this.state()) === 'error') {
        untracked(() => void this.load());
      }
      wasOnline = online;
    });
  }

  protected async load(project: NeedsYouProjectRef = this.project()): Promise<void> {
    const ticket = ++this.ticket;
    this.state.set('loading');
    try {
      const items = await this.api.projectQuestions(project);
      if (ticket !== this.ticket) {
        return;
      }
      this.items.set(items);
      this.state.set('ready');
    } catch (error: unknown) {
      if (ticket !== this.ticket) {
        return;
      }
      console.warn('chat rail: the questions could not be read', error);
      this.state.set('error');
    }
  }
}
