import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { Icon, IconName } from '../icon/icon';

export type IconBadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';
export type IconBadgeSize = 'md' | 'sm';

/**
 * An icon on a small tile in a tone (#1145 S7): the one "icon in a box" of the console, so a tier, a status and a
 * private repository's lock share one size and one corner. `md` leads a row; `sm` sits in a line of text, centred on
 * it without making the line taller. The look is the global `.tc-icon-badge` (base.css), which a status card's mark
 * shares, and which a component can put on its own host to be a badge without nesting one.
 *
 * Decorative unless it has a `label`: the word is then read with the line it sits in (visually hidden text, as with
 * `Seal`) and shown as the native hover hint, since a row's clipping surface would cut a kit tooltip off.
 *
 * ```html
 * <tc-icon-badge icon="lock" size="sm" label="Private" />
 * <tc-icon-badge icon="check" tone="success" />
 * ```
 */
@Component({
  selector: 'tc-icon-badge',
  imports: [Icon],
  template: `
    @if (icon(); as name) {
      <tc-icon [name]="name" size="sm" />
    }
    <ng-content />
    @if (label(); as words) {
      <span class="tc-sr-only">{{ words }}</span>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-icon-badge',
    '[class.tc-icon-badge--sm]': 'size() === "sm"',
    '[class.tc-icon-badge--accent]': 'tone() === "accent"',
    '[class.tc-icon-badge--success]': 'tone() === "success"',
    '[class.tc-icon-badge--warning]': 'tone() === "warning"',
    '[class.tc-icon-badge--danger]': 'tone() === "danger"',
    '[attr.title]': 'label()',
    '[attr.aria-hidden]': 'label() ? null : "true"',
  },
})
export class IconBadge {
  /** The glyph; leave it out to project a glyph of your own. */
  readonly icon = input<IconName | null>(null);
  readonly tone = input<IconBadgeTone>('neutral');
  readonly size = input<IconBadgeSize>('md');
  /** Its word for assistive tech and its hover hint; without one the badge is decoration beside words. */
  readonly label = input<string | null>(null);
}
