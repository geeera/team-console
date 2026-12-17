import { booleanAttribute, ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import { Icon, IconName } from '../icon/icon';
import { Spinner } from '../spinner/spinner';

export type StateKind = 'empty' | 'error' | 'loading';

const ICONS: Record<Exclude<StateKind, 'loading'>, IconName> = {
  empty: 'check',
  error: 'alert',
};

/**
 * The shared empty / error / loading block. `title` and `description` arrive already
 * translated by the caller; without a title the kit's default copy is used. The loading
 * kind is a polite live region, the error kind an alert, so screen readers hear the change.
 * An empty column uses `start` (#1423 O5): top-left, why it is empty, one action, context.
 *
 * ```html
 * <tc-state-block kind="error" [title]="t('projects.loadFailed')">
 *   <button tc-button tc-state-action (click)="retry()">{{ t('ui.error.retry') }}</button>
 * </tc-state-block>
 * ```
 */
@Component({
  selector: 'tc-state-block',
  imports: [Icon, Spinner, TranslocoPipe],
  templateUrl: './state-block.html',
  styleUrl: './state-block.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-state-block',
    '[class.tc-state-block--error]': 'kind() === "error"',
    '[class.tc-state-block--loading]': 'kind() === "loading"',
    '[class.tc-state-block--compact]': 'compact()',
    '[class.tc-state-block--start]': 'isStart()',
    '[class.tc-state-block--custom-icon]': 'icon() !== null',
    '[class.tc-state-block--desk]': 'hasDesk()',
    '[class.tc-state-block--sealed]': 'isSealed()',
    '[attr.role]': 'role()',
    '[attr.aria-live]': 'kind() === "loading" ? "polite" : null',
    '[attr.aria-busy]': 'kind() === "loading" ? "true" : null',
  },
})
export class StateBlock {
  readonly kind = input.required<StateKind>();
  readonly title = input<string>('');
  readonly description = input<string>('');
  /** A single quiet line inside a list instead of a centred block. */
  readonly compact = input(false, { transform: booleanAttribute });

  /**
   * The empty-state rule (#1423 O5): the block sits top-left in the column it replaces, the glyph beside a
   * left-aligned title, its words at `--measure`. It says why the column is empty (`description`), offers one next
   * action (`[tc-state-action]`) and carries context when there is any (`[tc-state-context]`, as wide as the column).
   * Ignored while compact.
   */
  readonly start = input(false, { transform: booleanAttribute });

  /**
   * Makes the title a heading at this level, for a block that heads a region of its own (a caught-up panel with
   * sections under it). Without it the title is a plain line; its look never changes.
   */
  readonly headingLevel = input<2 | 3 | 4 | 5 | 6 | null>(null);

  /**
   * Replaces the kind's glyph (✓ for empty, ⚠ for error) when that would say the wrong thing — e.g. a question mark
   * for "this could not be read", which is neither "nothing here" nor an alert. Ignored while loading.
   */
  readonly icon = input<IconName | null>(null);

  /** The words on the clear desk's stamp (already translated); only an empty, regular block shows it. */
  readonly stamp = input<string>('');
  /** The stamp is pressed on with its gesture instead of being there already. */
  readonly pressed = input(false, { transform: booleanAttribute });

  /**
   * A finished job's «Пульт» seal (#1327): the glyph inside a `--seal-size` ring, for a summary that closes a long
   * run (an import done). Only an empty, regular block without desk stamp words shows it.
   */
  readonly sealed = input(false, { transform: booleanAttribute });

  protected readonly isStart = computed(() => this.start() && !this.compact());

  protected readonly isSealed = computed(
    () => this.sealed() && this.kind() === 'empty' && !this.compact() && this.stamp() === '',
  );

  protected readonly hasDesk = computed(
    () => this.kind() === 'empty' && !this.compact() && this.stamp() !== '',
  );

  protected readonly glyph = computed<IconName | null>(() => {
    const kind = this.kind();
    return kind === 'loading' ? null : (this.icon() ?? ICONS[kind]);
  });

  protected readonly defaultTitleKey = computed(() => {
    switch (this.kind()) {
      case 'empty':
        return 'ui.empty.title';
      case 'error':
        return 'ui.error.title';
      case 'loading':
        return 'ui.loading';
    }
  });

  protected readonly role = computed(() => {
    switch (this.kind()) {
      case 'error':
        return 'alert';
      case 'loading':
        return 'status';
      case 'empty':
        return null;
    }
  });
}
