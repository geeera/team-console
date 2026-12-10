import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { itemHrefOf } from '@console/entities/goal';
import { TranslocoPipe } from '@console/shared/i18n';
import { Icon } from '@console/shared/ui';
import type { GoalItemDto } from '@shared/contracts';

/**
 * One item of «До цели» (#1324 §6): `#412` (or `TC-412`) and its title, a link built from the number — its GitHub page
 * in a new tab, or the console task in place (`&ngsp;` keeps a space between the parts of its accessible name). The
 * title is untrusted: interpolated as plain text, never HTML, never scanned for links. A URL that is neither
 * github.com nor a `/p/` path leaves the row as text.
 */
@Component({
  selector: 'tc-goal-item',
  imports: [Icon, RouterLink, TranslocoPipe],
  template: `
    @let it = item();
    @if (href(); as link) {
      @if (isExternal()) {
        <a class="gi" data-testid="goal-item" [href]="link" target="_blank" rel="noopener noreferrer">
          <span class="gi__id">{{ label() }}</span>
          @if (it.title !== '') {
            &ngsp;<span class="gi__title" dir="auto">{{ it.title }}</span>
          }
          <tc-icon class="gi__ext" name="external" size="sm" />
          &ngsp;<span class="tc-sr-only">{{ 'board.opensGitHub' | transloco }}</span>
        </a>
      } @else {
        <a class="gi" data-testid="goal-item" [routerLink]="link">
          <span class="gi__id">{{ label() }}</span>
          @if (it.title !== '') {
            &ngsp;<span class="gi__title" dir="auto">{{ it.title }}</span>
          }
        </a>
      }
    } @else {
      <span class="gi gi--text" data-testid="goal-item">
        <span class="gi__id">{{ label() }}</span>
        @if (it.title !== '') {
          &ngsp;<span class="gi__title" dir="auto">{{ it.title }}</span>
        }
      </span>
    }
  `,
  styleUrl: './goal-item.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GoalItem {
  readonly item = input.required<GoalItemDto>();
  /** The project the console path is built in. */
  readonly slug = input.required<string>();
  /** Replaces `#412` (e.g. «Спринт 6» for a sprint). */
  readonly name = input<string | null>(null);
  /** Without a URL the item opens as a console task; a sprint has no such page, so it stays text. */
  readonly isTask = input(true);

  protected readonly href = computed(() => {
    const item = this.item();
    return item.url === null && !this.isTask() ? null : itemHrefOf(item, this.slug());
  });
  protected readonly isExternal = computed(() => this.href()?.startsWith('https://') === true);
  protected readonly label = computed(() => {
    const item = this.item();
    return this.name() ?? item.key ?? `#${String(item.number)}`;
  });
}
